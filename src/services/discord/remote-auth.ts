// Bun's global WebSocket, typed with its `headers` option (the DOM typing of the global lacks it).
import { WebSocket } from "node:http";
import { AdapterError } from "../../core/errors.ts";
import { base64url, createRemoteAuthKeys, type RemoteAuthKeys } from "./remote-auth-keys.ts";
import { parseRemoteAuthPacket, usernameOf, type RemoteAuthPacket } from "./remote-auth-wire.ts";

/** Timers of a remote-auth session; tests fire them by hand. */
export interface RemoteAuthTimers {
  now(): number;
  /** Calls `fire` once after `ms` unless the returned call came first. */
  after(ms: number, fire: () => void): () => void;
  /** Calls `fire` every `ms` until the returned call. */
  every(ms: number, fire: () => void): () => void;
}

export const realRemoteAuthTimers: RemoteAuthTimers = {
  now: () => Date.now(),
  after(ms, fire) {
    const timer = setTimeout(fire, ms);
    return () => clearTimeout(timer);
  },
  every(ms, fire) {
    const timer = setInterval(fire, ms);
    return () => clearInterval(timer);
  },
};

/** The gateway rejects any other Origin (userdoccers, Remote Authentication > Connecting). */
export const DISCORD_ORIGIN = "https://discord.com";
/** Close code 4003 is Timeout: the session outlived `timeout_ms`. */
const CLOSE_TIMEOUT = 4003;

export const PHONE_CANCELLED = "폰에서 취소했어요.";
export const FINGERPRINT_MISMATCH =
  "디스코드가 보낸 QR 지문이 termsg의 키와 달라서 연결을 멈췄어요.";

export interface RemoteAuthOptions {
  readonly gatewayUrl: string;
  readonly userAgent: string;
  readonly timers: RemoteAuthTimers;
  readonly signal: AbortSignal;
  /** The handshake is done: show `url` as a QR until `expiresAt` (epoch ms). */
  onQr(url: string, expiresAt: number): void;
  /** The phone scanned the QR as `username` and asks its owner to confirm. */
  onScanned(username: string): void;
}

/** How a session ended without an error: a ticket to exchange, or a QR that timed out. */
export type RemoteAuthEnd =
  | { readonly kind: "ticket"; readonly ticket: string; readonly keys: RemoteAuthKeys }
  | { readonly kind: "expired" };

/**
 * One remote-auth gateway session (one QR): handshake, heartbeat, fingerprint check, then the
 * ticket. Rejects with an `AdapterError` on cancel, a fingerprint mismatch or a broken
 * connection, and with the abort reason on abort. The socket and timers are always closed.
 */
export async function runRemoteAuth(options: RemoteAuthOptions): Promise<RemoteAuthEnd> {
  const { signal, timers } = options;
  const keys = await createRemoteAuthKeys();
  signal.throwIfAborted();
  const ended = Promise.withResolvers<RemoteAuthEnd>();
  const stops: (() => void)[] = [];
  let acked = true;
  let expiresAt = 0;
  const socket = new WebSocket(options.gatewayUrl, {
    headers: { Origin: DISCORD_ORIGIN, "User-Agent": options.userAgent },
  });
  const send = (packet: object) => socket.send(JSON.stringify(packet));

  const heartbeat = () => {
    if (!acked) {
      ended.reject(new AdapterError("network", "디스코드 QR 연결이 응답하지 않아요"));
      return;
    }
    acked = false;
    send({ op: "heartbeat" });
  };

  const handle = async (packet: RemoteAuthPacket): Promise<void> => {
    switch (packet.op) {
      case "hello":
        stops.push(timers.every(packet.heartbeatInterval, heartbeat));
        stops.push(timers.after(packet.timeoutMs, () => ended.resolve({ kind: "expired" })));
        expiresAt = timers.now() + packet.timeoutMs;
        send({ op: "init", encoded_public_key: keys.publicKey });
        return;
      case "heartbeat_ack":
        acked = true;
        return;
      case "nonce_proof":
        send({ op: "nonce_proof", nonce: base64url(await keys.decrypt(packet.encryptedNonce)) });
        return;
      case "pending_remote_init":
        if (packet.fingerprint !== keys.fingerprint) {
          throw new AdapterError("auth", FINGERPRINT_MISMATCH);
        }
        options.onQr(`https://discord.com/ra/${packet.fingerprint}`, expiresAt);
        return;
      case "pending_ticket": {
        const payload = new TextDecoder().decode(await keys.decrypt(packet.encryptedUserPayload));
        options.onScanned(usernameOf(payload));
        return;
      }
      case "pending_login":
        ended.resolve({ kind: "ticket", ticket: packet.ticket, keys });
        return;
      case "cancel":
        throw new AdapterError("auth", PHONE_CANCELLED);
      case "unknown":
        return;
    }
  };

  // Packets are handled in order: a decrypt must finish before the next packet is read.
  let queue = Promise.resolve();
  const enqueue = (step: () => Promise<void> | void) => {
    queue = queue.then(step).catch((error: unknown) => ended.reject(error));
  };
  socket.addEventListener("message", (event) => {
    enqueue(() => handle(parseRemoteAuthPacket(event.data)));
  });
  socket.addEventListener("close", (event) => {
    enqueue(() => {
      if (event.code === CLOSE_TIMEOUT) ended.resolve({ kind: "expired" });
      else ended.reject(new AdapterError("network", `디스코드 QR 연결이 끊겼어요 (${event.code})`));
    });
  });
  const abort = () => ended.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await ended.promise;
  } finally {
    signal.removeEventListener("abort", abort);
    for (const stop of stops) stop();
    socket.close();
  }
}
