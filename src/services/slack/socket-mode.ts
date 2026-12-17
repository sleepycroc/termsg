import { AdapterError } from "../../core/errors.ts";
import type { Sleep } from "./api.ts";
import { isRecord, parseMessage, type JsonObject, type SlackMessage } from "./wire.ts";

const MAX_BACKOFF_MS = 30_000;

export interface SocketModeOptions {
  /** Calls `apps.connections.open` and returns its WebSocket URL. */
  readonly openUrl: () => Promise<string>;
  readonly onMessage: (message: SlackMessage) => void;
  readonly onError: (error: Error) => void;
  readonly sleep: Sleep;
}

export interface SocketMode {
  close(): void;
}

export function backoffMs(failures: number): number {
  return Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.max(0, failures - 1));
}

export function parseFrame(data: unknown): JsonObject | undefined {
  if (typeof data !== "string") return undefined;
  try {
    const frame: unknown = JSON.parse(data);
    return isRecord(frame) ? frame : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function messageEvent(frame: JsonObject): SlackMessage | undefined {
  const payload = frame["payload"];
  const event = isRecord(payload) ? payload["event"] : undefined;
  return isRecord(event) && event["type"] === "message" ? parseMessage(event) : undefined;
}

export function isFatal(error: unknown): boolean {
  return error instanceof AdapterError && (error.kind === "auth" || error.kind === "permission");
}

export function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Keeps one Socket Mode connection open: every envelope is acked by its
 * `envelope_id`, a `disconnect` frame or a dropped socket opens a fresh URL,
 * and rejected tokens stop the loop after one error. The back-off resets only
 * once a socket says `hello`, so a socket that keeps dropping backs off too.
 */
export function startSocketMode(options: SocketModeOptions): SocketMode {
  let stopped = false;
  let current: WebSocket | undefined;
  let failures = 0;

  const handleFrame = (socket: WebSocket, frame: JsonObject): void => {
    const envelopeId = frame["envelope_id"];
    if (typeof envelopeId === "string") socket.send(JSON.stringify({ envelope_id: envelopeId }));
    if (frame["type"] === "hello") failures = 0;
    if (frame["type"] === "disconnect") {
      if (frame["reason"] === "link_disabled") {
        stopped = true;
        options.onError(new AdapterError("unavailable", "Slack disabled Socket Mode for this app"));
      }
      reconnect(socket, 0);
      return;
    }
    if (frame["type"] !== "events_api") return;
    const message = messageEvent(frame);
    if (message !== undefined) options.onMessage(message);
  };

  const open = (url: string): void => {
    const socket = new WebSocket(url);
    current = socket;
    socket.addEventListener("message", (event) => {
      const frame = parseFrame(event.data);
      if (frame !== undefined) handleFrame(socket, frame);
    });
    socket.addEventListener("close", () => reconnect(socket, backoffMs(failures + 1)));
  };

  const connect = async (): Promise<void> => {
    while (!stopped) {
      try {
        const url = await options.openUrl();
        if (!stopped) open(url);
        return;
      } catch (error) {
        options.onError(asError(error));
        if (isFatal(error)) {
          stopped = true;
          return;
        }
        failures += 1;
        await options.sleep(backoffMs(failures));
      }
    }
  };

  const reconnect = (socket: WebSocket, delayMs: number): void => {
    if (current !== socket) return;
    current = undefined;
    socket.close();
    if (stopped) return;
    failures += 1;
    void options.sleep(delayMs).then(connect);
  };

  void connect();
  return {
    close() {
      stopped = true;
      current?.close();
      current = undefined;
    },
  };
}
