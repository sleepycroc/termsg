import { AdapterError } from "../../core/errors.ts";
import type { DiscordAuth } from "./credentials.ts";
import {
  parseFrame,
  parseHeartbeatInterval,
  parseMessage,
  parseReady,
  type DiscordMessage,
  type GatewayFrame,
} from "./wire.ts";

export const OP = {
  dispatch: 0,
  heartbeat: 1,
  identify: 2,
  resume: 6,
  reconnect: 7,
  invalidSession: 9,
  hello: 10,
  heartbeatAck: 11,
} as const;

const GUILDS = 1 << 0;
const GUILD_MESSAGES = 1 << 9;
const DIRECT_MESSAGES = 1 << 12;
const MESSAGE_CONTENT = 1 << 15;
export const BOT_INTENTS = GUILDS | GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT;

const CLOSE_RECONNECT = 4000;
const SESSION_LOST_CODES = new Set([4007, 4009]);
const MAX_BACKOFF_MS = 30_000;

export interface GatewayOptions {
  readonly auth: DiscordAuth;
  readonly identifyUrl: () => Promise<string>;
  readonly random: () => number;
  readonly onMessage: (message: DiscordMessage) => void;
  readonly onError: (error: AdapterError) => void;
  /** The gateway gave up for good; it will not reconnect. */
  readonly onFatal: (error: AdapterError) => void;
}

export interface Gateway {
  close(): void;
}

interface Session {
  readonly id: string;
  readonly resumeUrl: string;
}

function closeError(code: number): AdapterError | undefined {
  switch (code) {
    case 4004:
      return new AdapterError("auth", "Discord rejected the token on the gateway (4004)");
    case 4013:
    case 4014:
      return new AdapterError(
        "permission",
        `Discord refused the gateway intents (${code}). Enable the Message Content intent for your bot in the developer portal (Bot > Privileged Gateway Intents).`,
      );
    case 4010:
    case 4011:
    case 4012:
      return new AdapterError("unavailable", `Discord closed the gateway for good (${code})`);
    default:
      return undefined;
  }
}

function versioned(base: string): string {
  const url = new URL(base);
  url.searchParams.set("v", "10");
  url.searchParams.set("encoding", "json");
  return url.toString();
}

function identifyPayload(auth: DiscordAuth): object {
  const properties = { os: process.platform, browser: "termsg", device: "termsg" };
  return auth.tokenType === "bot"
    ? { token: auth.token, intents: BOT_INTENTS, properties }
    : { token: auth.token, properties };
}

export function openGateway(options: GatewayOptions): Gateway {
  let socket: WebSocket | undefined;
  let session: Session | undefined;
  let seq: number | undefined;
  let resuming = false;
  let acked = true;
  let attempts = 0;
  let closed = false;
  let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  const send = (ws: WebSocket, op: number, d: unknown) => ws.send(JSON.stringify({ op, d }));
  const beat = (ws: WebSocket) => send(ws, OP.heartbeat, seq ?? null);

  const stopHeartbeat = () => clearTimeout(heartbeatTimer);

  const forgetSession = () => {
    session = undefined;
    seq = undefined;
  };

  const schedule = (delayMs: number) => {
    if (closed) return;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => void connect(), delayMs);
  };

  const backoff = () => {
    const delay = attempts === 0 ? 0 : Math.min(1000 * 2 ** (attempts - 1), MAX_BACKOFF_MS);
    attempts += 1;
    return delay;
  };

  const restart = (ws: WebSocket, delayMs: number) => {
    stopHeartbeat();
    socket = undefined;
    ws.close(CLOSE_RECONNECT, "reconnecting");
    schedule(delayMs);
  };

  const startHeartbeat = (ws: WebSocket, interval: number) => {
    stopHeartbeat();
    acked = true;
    const tick = () => {
      if (!acked) {
        restart(ws, backoff());
        return;
      }
      acked = false;
      beat(ws);
      heartbeatTimer = setTimeout(tick, interval);
    };
    heartbeatTimer = setTimeout(tick, interval * options.random());
  };

  const dispatch = (frame: GatewayFrame) => {
    switch (frame.t) {
      case "READY": {
        const ready = parseReady(frame.d);
        session = { id: ready.sessionId, resumeUrl: ready.resumeGatewayUrl };
        attempts = 0;
        break;
      }
      case "RESUMED":
        resuming = false;
        attempts = 0;
        break;
      case "MESSAGE_CREATE":
        options.onMessage(parseMessage(frame.d));
        break;
      case undefined:
      default:
        break;
    }
  };

  const onFrame = (ws: WebSocket, frame: GatewayFrame) => {
    switch (frame.op) {
      case OP.hello:
        startHeartbeat(ws, parseHeartbeatInterval(frame.d));
        if (session !== undefined && seq !== undefined) {
          resuming = true;
          send(ws, OP.resume, { token: options.auth.token, session_id: session.id, seq });
        } else {
          send(ws, OP.identify, identifyPayload(options.auth));
        }
        return;
      case OP.heartbeatAck:
        acked = true;
        return;
      case OP.heartbeat:
        beat(ws);
        return;
      case OP.dispatch:
        if (frame.s !== undefined) seq = frame.s;
        dispatch(frame);
        return;
      case OP.reconnect:
        restart(ws, 0);
        return;
      case OP.invalidSession:
        if (frame.d !== true) forgetSession();
        restart(ws, 1000 + options.random() * 4000);
        return;
      default:
        return;
    }
  };

  const onClose = (ws: WebSocket, code: number) => {
    if (ws !== socket) return;
    socket = undefined;
    stopHeartbeat();
    if (closed) return;
    const fatal = closeError(code);
    if (fatal !== undefined) {
      closed = true;
      options.onFatal(fatal);
      return;
    }
    if (resuming || SESSION_LOST_CODES.has(code)) forgetSession();
    resuming = false;
    schedule(backoff());
  };

  const connect = async () => {
    let base: string;
    try {
      base = session?.resumeUrl ?? (await options.identifyUrl());
    } catch (error) {
      options.onError(
        error instanceof AdapterError
          ? error
          : new AdapterError("network", "could not find the Discord gateway", { cause: error }),
      );
      schedule(backoff());
      return;
    }
    if (closed) return;
    const ws = new WebSocket(versioned(base));
    socket = ws;
    ws.addEventListener("message", (event) => {
      if (ws !== socket || typeof event.data !== "string") return;
      try {
        onFrame(ws, parseFrame(event.data));
      } catch (error) {
        if (error instanceof AdapterError) options.onError(error);
        else throw error;
      }
    });
    ws.addEventListener("close", (event) => onClose(ws, event.code));
  };

  schedule(0);

  return {
    close() {
      closed = true;
      clearTimeout(reconnectTimer);
      stopHeartbeat();
      socket?.close(1000, "closing");
      socket = undefined;
    },
  };
}
