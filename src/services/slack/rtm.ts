import type { Sleep } from "./api.ts";
import type { PollTicker } from "./config.ts";
import { asError, backoffMs, isFatal, parseFrame } from "./socket-mode.ts";
import { parseMessage, type JsonObject, type SlackMessage } from "./wire.ts";

export interface RtmOptions {
  /** Calls `rtm.connect` and returns its WebSocket URL (valid for 30 s). */
  readonly openUrl: () => Promise<string>;
  /** Sent with the WebSocket upgrade: a session's cookie and UA. */
  readonly headers: Readonly<Record<string, string>>;
  readonly onMessage: (message: SlackMessage) => void;
  /** A socket after the first said `hello`: messages sent meanwhile are to be fetched. */
  readonly onReconnected: () => void;
  readonly onError: (error: Error) => void;
  /** `rtm.connect` was refused for good; the loop has stopped. */
  readonly onStopped: (error: Error) => void;
  readonly sleep: Sleep;
  readonly pingTicker: PollTicker;
}

export interface Rtm {
  close(): void;
}

/** The web client's origin, sent on the upgrade as the reference clients do. */
const ORIGIN = "https://app.slack.com";

/**
 * Bun's WebSocket takes upgrade headers (https://bun.com/docs/runtime/http/websockets), but the
 * global type resolves to lib.dom's constructor without them, so it is built through `Reflect`.
 */
function socketWithHeaders(url: string, headers: Readonly<Record<string, string>>): WebSocket {
  const created: unknown = Reflect.construct(WebSocket, [
    url,
    { headers: { origin: ORIGIN, ...headers } },
  ]);
  if (!(created instanceof WebSocket)) throw new Error("the RTM WebSocket was not created");
  return created;
}

/**
 * Keeps one RTM connection open (https://docs.slack.dev/legacy/legacy-rtm-api): `goodbye`, an
 * `error` frame, a dropped socket or a ping unanswered by the next tick opens a fresh URL, backing
 * off until a socket says `hello`; a rejected token stops the loop.
 */
export function startRtm(options: RtmOptions): Rtm {
  let stopped = false;
  let current: WebSocket | undefined;
  let failures = 0;
  let greeted = false;
  let nextId = 1;
  let unanswered: number | undefined;

  const handleFrame = (socket: WebSocket, frame: JsonObject): void => {
    switch (frame["type"]) {
      case "hello":
        failures = 0;
        if (greeted) options.onReconnected();
        greeted = true;
        return;
      case "pong":
        if (frame["reply_to"] === unanswered) unanswered = undefined;
        return;
      case "goodbye":
      case "error":
        reconnect(socket, 0);
        return;
      case "message": {
        const message = parseMessage(frame);
        if (message !== undefined) options.onMessage(message);
        return;
      }
      default:
        return;
    }
  };

  const open = (url: string): void => {
    const socket = socketWithHeaders(url, options.headers);
    current = socket;
    unanswered = undefined;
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
        if (isFatal(error)) {
          stopped = true;
          options.onStopped(asError(error));
          return;
        }
        options.onError(asError(error));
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

  const stopPings = options.pingTicker(async () => {
    const socket = current;
    if (socket === undefined || socket.readyState !== WebSocket.OPEN) return;
    if (unanswered !== undefined) {
      reconnect(socket, 0);
      return;
    }
    unanswered = nextId++;
    socket.send(JSON.stringify({ id: unanswered, type: "ping" }));
  });

  void connect();
  return {
    close() {
      stopped = true;
      stopPings();
      current?.close();
      current = undefined;
    },
  };
}
