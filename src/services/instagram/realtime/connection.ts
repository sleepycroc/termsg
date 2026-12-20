import { ACCEPT_ENCODING } from "../chrome/templates.ts";
import type { Wait } from "../poller.ts";
import { WEB_ORIGIN } from "../web/protocol.ts";
import { DeltaError, parseFrame, type Operation } from "./deltas.ts";
import { decodeFrames, FrameError, joinFrames, type DgwFrame } from "./frames.ts";
import { ProtobufError } from "./protobuf.ts";
import type { SocketFactory } from "./socket.ts";

export const GATEWAY_URL = "wss://gateway.instagram.com/ws/lightspeed";
const PING_EVERY_MS = 10_000;
/** Three pings without a pong is the 30 s pong timeout. */
const MAX_MISSED_PONGS = 3;
const UNAUTHORIZED_CLOSE = 4003;
const MAILBOX_DATABASE = 223;
const STREAM = 0;
const FIRST_REQUEST_ID = 4;
const WEB_SYNC_USER_AGENT = "WMI Web";
const DELTA_PROCESSOR_DOC_ID = "27931342966497053";

export interface SocketIds {
  readonly appId: string;
  readonly viewerFbid: string;
  readonly deviceId: string;
}

export interface SocketSetup {
  readonly url: string;
  readonly cookie: string;
  readonly userAgent: string;
  /** The login browser's `accept-language`, as the session's web requests send it. */
  readonly acceptLanguage: string;
  readonly page: SocketIds;
  /** The mailbox sequence id to subscribe from, and when termsg learned it. */
  readonly seqId: bigint;
  readonly seqAtMs: number;
  /** Reconnects since the socket was last live. */
  readonly retries: number;
}

export type SessionEnd =
  | { readonly kind: "deauth"; readonly reason: string }
  | { readonly kind: "dropped"; readonly reason: string }
  /** The sequence id is too old; the next connect must ask the mailbox for a fresh one. */
  | { readonly kind: "resnapshot"; readonly reason: string };

export interface SessionHooks {
  /** The gateway confirmed the subscription; deltas flow from now on. */
  live(): void;
  delta(operation: Extract<Operation, { kind: "delta" }>): void;
}

export function socketUrl(setup: SocketSetup): string {
  const url = new URL(setup.url);
  const query: [string, string][] = [
    ["x-dgw-appid", setup.page.appId],
    ["x-dgw-appversion", "0"],
    ["x-dgw-authtype", "6:0"],
    ["x-dgw-version", "5"],
    ["x-dgw-uuid", setup.page.viewerFbid],
    ["x-dgw-tier", "prod"],
    ["x-dgw-deviceid", setup.page.deviceId],
  ];
  for (const [key, value] of query) url.searchParams.set(key, value);
  return url.href;
}

/** The stream's first data frame: subscribe to the mailbox from `seqId` on. */
export function streamInit(setup: SocketSetup): string {
  const syncParams = JSON.stringify({
    user_agent: WEB_SYNC_USER_AGENT,
    snapshot_at_ms: setup.seqAtMs,
    prevalidated_graphql_doc_id: DELTA_PROCESSOR_DOC_ID,
  });
  const query = JSON.stringify({
    database: MAILBOX_DATABASE,
    last_applied_cursor: `{"seq_id":${setup.seqId}}`,
    sync_params: syncParams,
    epoch_id: 0,
    version: "-3",
    failure_count: setup.retries,
  });
  return JSON.stringify({
    app_id: setup.page.appId,
    device_id: setup.page.deviceId,
    payload: query,
    request_id: FIRST_REQUEST_ID + setup.retries,
    type: 2,
  });
}

/**
 * The upgrade's own headers in the order and casing Chrome 159 sends them (#88 PR-C capture); the
 * socket adds `Host`, `Connection`, `Upgrade` and the `Sec-WebSocket-*` fields. Chrome sends no
 * `Sec-Fetch-*` on a WebSocket upgrade.
 */
export const upgradeHeaders = (
  setup: Pick<SocketSetup, "cookie" | "userAgent" | "acceptLanguage">,
): [string, string][] => [
  ["Pragma", "no-cache"],
  ["Cache-Control", "no-cache"],
  ["User-Agent", setup.userAgent],
  ["Origin", WEB_ORIGIN],
  ["Accept-Encoding", ACCEPT_ENCODING],
  ["Accept-Language", setup.acceptLanguage],
  ["Cookie", setup.cookie],
];

const establishedOk = (params: string): boolean => {
  try {
    const body: unknown = JSON.parse(params);
    const code = typeof body === "object" && body !== null && "code" in body ? body.code : body;
    return code === 200;
  } catch {
    return false;
  }
};

/**
 * One socket connection, from the upgrade until it ends. Resolves (never rejects) with why it
 * ended; `signal` closes it.
 */
export function runSession(
  setup: SocketSetup,
  hooks: SessionHooks,
  io: { readonly wait: Wait; readonly socket: SocketFactory },
  signal: AbortSignal,
): Promise<SessionEnd> {
  return new Promise((resolve) => {
    const stop = new AbortController();
    let missed = 0;
    let failure = "";
    let peerClosed = false;
    let socket: ReturnType<SocketFactory> | undefined;

    const finish = (end: SessionEnd): void => {
      if (stop.signal.aborted) return;
      stop.abort();
      signal.removeEventListener("abort", onAbort);
      if (!peerClosed) socket?.close(1000);
      resolve(end);
    };
    const onAbort = (): void => finish({ kind: "dropped", reason: "closed by termsg" });
    signal.addEventListener("abort", onAbort, { once: true });
    const send = (...frames: DgwFrame[]): void => socket?.send(joinFrames(frames));

    const heartbeat = async (): Promise<void> => {
      while (!stop.signal.aborted) {
        await io.wait(PING_EVERY_MS, stop.signal);
        if (stop.signal.aborted) return;
        if (missed >= MAX_MISSED_PONGS)
          return finish({ kind: "dropped", reason: "no pong for 30 s" });
        missed += 1;
        send({ kind: "ping" });
      }
    };

    const onOperation = (operation: Operation): void => {
      switch (operation.kind) {
        case "subscribed":
          return hooks.live();
        case "delta":
          return hooks.delta(operation);
        case "resnapshot":
          return finish({ kind: "resnapshot", reason: operation.reason });
        case "failure":
          return finish({ kind: "dropped", reason: `sync failure: ${operation.reason}` });
      }
    };
    const onData = (payload: string): void => {
      try {
        for (const operation of parseFrame(payload)) onOperation(operation);
      } catch (error) {
        if (!(error instanceof DeltaError) && !(error instanceof ProtobufError)) throw error;
        finish({ kind: "dropped", reason: error.message });
      }
    };

    const onFrame = (frame: DgwFrame): void => {
      switch (frame.kind) {
        case "pong":
          missed = 0;
          return;
        case "ping":
          missed = 0;
          return send({ kind: "pong" });
        case "deauth":
          return finish({ kind: "deauth", reason: "deauth frame" });
        case "drain":
          return finish({ kind: "dropped", reason: "the gateway asked to reconnect" });
        case "establish":
          if (frame.stream !== STREAM) return;
          if (!establishedOk(frame.params)) {
            return finish({ kind: "dropped", reason: `inbox stream refused: ${frame.params}` });
          }
          heartbeat().catch(() => finish({ kind: "dropped", reason: "heartbeat failed" }));
          return;
        case "data":
          if (frame.needsAck) send({ kind: "ack", stream: frame.stream, ackId: frame.ackId });
          if (frame.stream === STREAM) onData(frame.payload);
          return;
        case "end":
          if (frame.stream === STREAM) finish({ kind: "dropped", reason: "inbox stream ended" });
          return;
        case "ack":
        case "unknown":
          return;
      }
    };

    try {
      socket = io.socket(socketUrl(setup), upgradeHeaders(setup), {
        open: () =>
          send(
            { kind: "establish", stream: STREAM, params: "" },
            { kind: "data", stream: STREAM, ackId: 0, needsAck: true, payload: streamInit(setup) },
          ),
        message(data) {
          try {
            for (const frame of decodeFrames(new Uint8Array(data))) onFrame(frame);
          } catch (error) {
            if (!(error instanceof FrameError)) throw error;
            finish({ kind: "dropped", reason: error.message });
          }
        },
        error(message) {
          failure = message;
        },
        close(code, why) {
          peerClosed = true;
          const reason = `closed with ${code} ${why || failure}`.trim();
          finish({ kind: code === UNAUTHORIZED_CLOSE ? "deauth" : "dropped", reason });
        },
      });
    } catch (error) {
      finish({ kind: "dropped", reason: error instanceof Error ? error.message : String(error) });
    }
  });
}
