import type { Socket, SocketEvents } from "../realtime/socket.ts";
import { WS } from "./curl.ts";
import { FROM_HELPER, readJson, type Frame } from "./ipc.ts";

const ABNORMAL = 1006;

/**
 * A socket whose opening waits on `opening` (the library installed, the helper running). A close
 * before then cancels it; a failure to get there ends it with close 1006 and the error's text.
 */
export function deferredSocket(
  opening: Promise<(events: SocketEvents) => Socket>,
  events: SocketEvents,
): Socket {
  let inner: Socket | undefined;
  let cancelled = false;
  opening.then(
    (open) => {
      if (!cancelled) inner = open(events);
    },
    (error: unknown) => {
      if (!cancelled)
        events.close(ABNORMAL, error instanceof Error ? error.message : String(error));
    },
  );
  return {
    send: (bytes) => inner?.send(bytes),
    close(code) {
      cancelled = true;
      inner?.close(code);
    },
  };
}

/** `WS_SEND`'s payload: the binary flag, then the message. */
export function binaryMessage(bytes: Uint8Array): Uint8Array {
  const payload = new Uint8Array(bytes.length + 1);
  payload[0] = WS.binary;
  payload.set(bytes, 1);
  return payload;
}

const closeOf = (payload: Uint8Array): { readonly code: number; readonly reason: string } => {
  const value = readJson(payload);
  if (typeof value !== "object" || value === null) return { code: ABNORMAL, reason: "" };
  const code = "code" in value && typeof value.code === "number" ? value.code : ABNORMAL;
  const reason = "reason" in value && typeof value.reason === "string" ? value.reason : "";
  return { code, reason };
};

/** Hands a helper frame for an open socket to its events; `WS_CLOSED` and `ERR` end it. */
export function socketFrame(
  sockets: Map<number, SocketEvents>,
  frame: Frame,
  events: SocketEvents,
): void {
  if (frame.type === FROM_HELPER.wsUp) events.open();
  else if (frame.type === FROM_HELPER.wsMsg) events.message(new Uint8Array(frame.payload).buffer);
  else if (frame.type === FROM_HELPER.wsClosed || frame.type === FROM_HELPER.err) {
    sockets.delete(frame.id);
    const end =
      frame.type === FROM_HELPER.err ? { code: ABNORMAL, reason: "" } : closeOf(frame.payload);
    events.close(end.code, end.reason);
  }
}
