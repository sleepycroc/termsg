import type { ServerWebSocket } from "bun";
import type { DiscordEndpoints } from "./adapter.ts";
import { base64url } from "./remote-auth-keys.ts";
import type { RemoteAuthTimers } from "./remote-auth.ts";

export const FAKE_TOKEN = "termsg-fake-discord-user-token-123";
export const FAKE_USER = { id: "4242", username: "user", global_name: "User" };
export const TIMEOUT_MS = 125_000;
const WAIT_MS = 2000;
const OAEP = { name: "RSA-OAEP", hash: "SHA-256" } as const;
const KEY_BITS = 2048;

export interface FakeOptions {
  readonly wrongFingerprint?: boolean;
  readonly captcha?: boolean;
  readonly ackHeartbeats?: boolean;
}

interface Upgrade {
  readonly origin: string | null;
  readonly userAgent: string | null;
}

/** One gateway connection as the fake saw it. */
interface Session extends Upgrade {
  readonly socket: ServerWebSocket<Upgrade>;
  key?: CryptoKey;
  nonce?: string;
  fingerprint?: string;
  nonceProved: boolean;
  heartbeats: number;
  closed: boolean;
}

/** Timers that fire only when the test says so; `now` stays at `start`. */
export function manualTimers(start = 1_000_000) {
  const afters = new Set<() => void>();
  const everys = new Set<() => void>();
  const timers: RemoteAuthTimers = {
    now: () => start,
    after(_ms, fire) {
      afters.add(fire);
      return () => {
        afters.delete(fire);
      };
    },
    every(_ms, fire) {
      everys.add(fire);
      return () => {
        everys.delete(fire);
      };
    },
  };
  return {
    timers,
    start,
    timeout() {
      for (const fire of [...afters]) fire();
    },
    beat() {
      for (const fire of [...everys]) fire();
    },
    pending: () => afters.size + everys.size,
  };
}

const encrypt = async (key: CryptoKey, text: string) =>
  Buffer.from(await crypto.subtle.encrypt(OAEP, key, new TextEncoder().encode(text))).toString(
    "base64",
  );

/**
 * A remote-auth gateway and REST stand-in on 127.0.0.1 playing the documented packets with real
 * RSA-OAEP against the client's public key; the test drives the phone with `scan`, `approve`,
 * `cancel` and `expire`.
 */
export function startFakeRemoteAuth(options: FakeOptions = {}) {
  const sessions: Session[] = [];
  const watchers = new Set<() => void>();
  const notify = () => {
    for (const watch of watchers) watch();
  };
  const send = (session: Session, packet: object) => session.socket.send(JSON.stringify(packet));

  const onPacket = async (session: Session, packet: Record<string, unknown>) => {
    if (packet["op"] === "heartbeat") {
      session.heartbeats += 1;
      if (options.ackHeartbeats !== false) send(session, { op: "heartbeat_ack" });
    } else if (packet["op"] === "init" && typeof packet["encoded_public_key"] === "string") {
      const spki = Buffer.from(packet["encoded_public_key"], "base64");
      session.key = await crypto.subtle.importKey("spki", spki, OAEP, true, ["encrypt"]);
      // The gateway takes only 2048-bit RSA-OAEP keys; any other size fails the handshake.
      if (Reflect.get(session.key.algorithm, "modulusLength") !== KEY_BITS) {
        return session.socket.close(4001, "bad key size");
      }
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", spki));
      session.fingerprint = options.wrongFingerprint === true ? "x".repeat(43) : base64url(digest);
      const nonce = crypto.getRandomValues(new Uint8Array(32));
      session.nonce = base64url(nonce);
      const encrypted = await crypto.subtle.encrypt(OAEP, session.key, nonce);
      send(session, {
        op: "nonce_proof",
        encrypted_nonce: Buffer.from(encrypted).toString("base64"),
      });
    } else if (packet["op"] === "nonce_proof") {
      if (packet["nonce"] !== session.nonce) return session.socket.close(4001, "bad nonce");
      session.nonceProved = true;
      send(session, { op: "pending_remote_init", fingerprint: session.fingerprint });
    }
  };

  const bySocket = new Map<ServerWebSocket<Upgrade>, Session>();
  const server = Bun.serve<Upgrade>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/remote-auth") {
        const data = {
          origin: req.headers.get("origin"),
          userAgent: req.headers.get("user-agent"),
        };
        if (srv.upgrade(req, { data })) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }
      if (req.method === "POST" && url.pathname === "/api/v9/users/@me/remote-auth/login") {
        if (options.captcha === true) {
          return Response.json({ captcha_key: ["captcha-required"] }, { status: 400 });
        }
        const body: unknown = await req.json();
        const ticket = typeof body === "object" && body !== null ? Reflect.get(body, "ticket") : 0;
        const session = sessions.find((_, index) => ticket === `ticket-${index}`);
        if (session?.key === undefined) return Response.json({ message: "bad" }, { status: 400 });
        return Response.json({ encrypted_token: await encrypt(session.key, FAKE_TOKEN) });
      }
      if (req.method === "GET" && url.pathname === "/api/v10/users/@me") {
        return req.headers.get("authorization") === FAKE_TOKEN
          ? Response.json(FAKE_USER)
          : Response.json({ message: "401: Unauthorized" }, { status: 401 });
      }
      return Response.json({ message: "Unknown route" }, { status: 404 });
    },
    websocket: {
      open(ws) {
        const session = {
          ...ws.data,
          socket: ws,
          nonceProved: false,
          heartbeats: 0,
          closed: false,
        };
        bySocket.set(ws, session);
        sessions.push(session);
        ws.send(
          JSON.stringify({ op: "hello", heartbeat_interval: 41_250, timeout_ms: TIMEOUT_MS }),
        );
        notify();
      },
      async message(ws, raw) {
        const parsed: unknown = JSON.parse(String(raw));
        const session = bySocket.get(ws);
        if (session !== undefined && typeof parsed === "object" && parsed !== null) {
          await onPacket(session, Object.fromEntries(Object.entries(parsed)));
        }
        notify();
      },
      close(ws) {
        const session = bySocket.get(ws);
        if (session !== undefined) session.closed = true;
        notify();
      },
    },
  });

  const until = <T>(what: string, check: () => T | undefined): Promise<T> =>
    new Promise((resolve, reject) => {
      const watch = () => {
        const found = check();
        if (found === undefined) return;
        watchers.delete(watch);
        clearTimeout(timer);
        resolve(found);
      };
      const timer = setTimeout(() => {
        watchers.delete(watch);
        reject(new Error(`fake remote auth: timed out waiting for ${what}`));
      }, WAIT_MS);
      watchers.add(watch);
      watch();
    });

  const latest = () => {
    const session = sessions.at(-1);
    if (session === undefined) throw new Error("fake remote auth: no session yet");
    return session;
  };

  return {
    sessions,
    endpoints(timers: RemoteAuthTimers): DiscordEndpoints {
      const base = `127.0.0.1:${server.port}`;
      return {
        apiBaseUrl: `http://${base}/api/v10`,
        timing: { now: () => Date.now(), sleep: async () => {} },
        jitter: () => 0,
        remoteAuth: {
          gatewayUrl: `ws://${base}/remote-auth?v=2`,
          loginUrl: `http://${base}/api/v9/users/@me/remote-auth/login`,
          timers,
        },
      };
    },
    /** Resolves once `count` sessions finished the handshake (their QR can be shown). */
    qrReady: (count: number) =>
      until(`${count} handshakes`, () =>
        sessions.filter((s) => s.nonceProved).length >= count ? sessions : undefined,
      ),
    heartbeats: (count: number) =>
      until(`${count} heartbeats`, () => (latest().heartbeats >= count ? true : undefined)),
    allClosed: () =>
      until("every socket closed", () => (sessions.every((s) => s.closed) ? true : undefined)),
    async scan() {
      const session = latest();
      if (session.key === undefined) throw new Error("fake remote auth: no key yet");
      const payload = `${FAKE_USER.id}:0:0:${FAKE_USER.username}`;
      send(session, {
        op: "pending_ticket",
        encrypted_user_payload: await encrypt(session.key, payload),
      });
    },
    approve() {
      send(latest(), { op: "pending_login", ticket: `ticket-${sessions.length - 1}` });
    },
    cancel() {
      send(latest(), { op: "cancel" });
      latest().socket.close(1000);
    },
    expire() {
      latest().socket.close(4003, "timeout");
    },
    stop: () => server.stop(true),
  };
}

export type FakeRemoteAuth = ReturnType<typeof startFakeRemoteAuth>;
