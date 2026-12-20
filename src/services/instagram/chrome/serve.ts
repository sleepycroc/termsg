import type { Engine } from "./engine.ts";
import {
  FROM_HELPER,
  frameReader,
  jsonPayload,
  readJson,
  readU32,
  TO_HELPER,
  type Frame,
  type RequestHead,
  type Send,
  type SocketClose,
  type SocketHead,
} from "./ipc.ts";

/** How long a poll may block while transfers run; with none, the loop waits for the next frame. */
export const BUSY_POLL_MS = 5;

const isPairs = (value: unknown): value is [string, string][] =>
  Array.isArray(value) &&
  value.every(
    (pair: unknown) =>
      Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === "string"),
  );

const isHead = (value: unknown): value is RequestHead =>
  typeof value === "object" &&
  value !== null &&
  "method" in value &&
  typeof value.method === "string" &&
  "url" in value &&
  typeof value.url === "string" &&
  "target" in value &&
  typeof value.target === "string" &&
  "bodyLength" in value &&
  typeof value.bodyLength === "number" &&
  "weight" in value &&
  typeof value.weight === "number" &&
  "headers" in value &&
  isPairs(value.headers);

const isSocketHead = (value: unknown): value is SocketHead =>
  typeof value === "object" &&
  value !== null &&
  "url" in value &&
  typeof value.url === "string" &&
  "target" in value &&
  typeof value.target === "string" &&
  "order" in value &&
  Array.isArray(value.order) &&
  value.order.every((name: unknown) => typeof name === "string") &&
  "headers" in value &&
  isPairs(value.headers);

const isClose = (value: unknown): value is SocketClose =>
  typeof value === "object" &&
  value !== null &&
  "code" in value &&
  typeof value.code === "number" &&
  "reason" in value &&
  typeof value.reason === "string";

/**
 * The helper's loop: frames from `input` drive `engine`, and every step runs perform → info_read
 * → poll. A poll blocks this thread, so the loop yields to the event loop after each step to read
 * stdin; with no transfer it sleeps until the next frame. It ends on `SHUTDOWN` or the end of
 * `input` (termsg closed the pipe or died), and closes the engine either way.
 */
export async function serve(
  input: AsyncIterable<Uint8Array>,
  send: Send,
  engine: Engine,
): Promise<void> {
  const read = frameReader();
  const bodies = new Map<number, { head: RequestHead; parts: Uint8Array[]; size: number }>();
  const state = { done: false };
  let wake: (() => void) | undefined;
  const nudge = () => {
    wake?.();
    wake = undefined;
  };

  const startWhenComplete = (id: number) => {
    const pending = bodies.get(id);
    if (pending === undefined || pending.size < pending.head.bodyLength) return;
    bodies.delete(id);
    engine.start(id, pending.head, Buffer.concat(pending.parts));
  };
  const handle = (frame: Frame) => {
    const { type, id, payload } = frame;
    if (type === TO_HELPER.req) {
      const head = readJson(payload);
      if (!isHead(head)) {
        send(FROM_HELPER.err, id, jsonPayload({ curlCode: -1, message: "malformed request head" }));
        return;
      }
      bodies.set(id, { head, parts: [], size: 0 });
      startWhenComplete(id);
    } else if (type === TO_HELPER.reqBody) {
      const pending = bodies.get(id);
      if (pending === undefined) return;
      pending.parts.push(payload);
      pending.size += payload.length;
      startWhenComplete(id);
    } else if (type === TO_HELPER.abort) {
      bodies.delete(id);
      engine.abort(id);
    } else if (type === TO_HELPER.credit) {
      engine.credit(id, readU32(payload));
    } else if (type === TO_HELPER.wsOpen) {
      const head = readJson(payload);
      if (isSocketHead(head)) engine.wsOpen(id, head);
      else
        send(
          FROM_HELPER.wsClosed,
          id,
          jsonPayload({ code: 1006, reason: "malformed socket head" }),
        );
    } else if (type === TO_HELPER.wsSend) {
      engine.wsSend(id, payload[0] ?? 0, payload.slice(1));
    } else if (type === TO_HELPER.wsClose) {
      const close = readJson(payload);
      if (isClose(close)) engine.wsClose(id, close.code, close.reason);
    } else if (type === TO_HELPER.ping) {
      send(FROM_HELPER.pong, id);
    } else if (type === TO_HELPER.shutdown) {
      state.done = true;
    }
  };

  const pump = (async () => {
    try {
      for await (const chunk of input) {
        for (const frame of read(chunk)) handle(frame);
        nudge();
        if (state.done) return;
      }
    } finally {
      state.done = true;
      nudge();
    }
  })();

  try {
    while (!state.done) {
      const busy = engine.step(BUSY_POLL_MS);
      if (state.done) break;
      await (busy
        ? new Promise<void>((resolve) => setImmediate(resolve))
        : new Promise<void>((resolve) => (wake = resolve)));
    }
  } finally {
    engine.close();
  }
  await pump;
}
