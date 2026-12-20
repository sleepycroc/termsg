import { describe, expect, test } from "bun:test";
import type { Engine } from "./engine.ts";
import {
  encodeFrame,
  FROM_HELPER,
  jsonPayload,
  TO_HELPER,
  u32Payload,
  type FrameType,
} from "./ipc.ts";
import { serve } from "./serve.ts";

const HEAD = {
  method: "POST",
  url: "https://127.0.0.1/",
  headers: [],
  target: "chrome154",
  bodyLength: 4,
  weight: 256,
};

/** stdin as the test feeds it: each `push` is one read, `end` is EOF. */
function pipe() {
  const chunks: Uint8Array[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  const input: AsyncIterable<Uint8Array> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = chunks.shift();
        if (next !== undefined) yield next;
        else if (ended) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
  return {
    input,
    push(bytes: Uint8Array) {
      chunks.push(bytes);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
  };
}

function recordingEngine() {
  const calls: string[] = [];
  let started: ((call: string) => void) | undefined;
  const engine: Engine = {
    start(id, head, body) {
      const call = `start ${id} ${head.method} ${[...body].join(",")}`;
      calls.push(call);
      started?.(call);
    },
    abort: (id) => void calls.push(`abort ${id}`),
    credit: (id, bytes) => void calls.push(`credit ${id} ${bytes}`),
    wsOpen: (id, head) => void calls.push(`wsOpen ${id} ${head.url} ${head.order.join(",")}`),
    wsSend: (id, flags, bytes) => void calls.push(`wsSend ${id} ${flags} ${[...bytes].join(",")}`),
    wsClose: (id, code, reason) => void calls.push(`wsClose ${id} ${code} ${reason}`),
    step: () => false,
    close: () => void calls.push("close"),
  };
  return { engine, calls, nextStart: () => new Promise<string>((resolve) => (started = resolve)) };
}

describe("the helper loop", () => {
  test("answers PING, starts a request once its body is complete, and passes ABORT and CREDIT", async () => {
    const stdin = pipe();
    const { engine, calls, nextStart } = recordingEngine();
    const sent: [FrameType, number][] = [];
    const pong = Promise.withResolvers<void>();
    const done = serve(
      stdin.input,
      (type, id) => {
        sent.push([type, id]);
        if (type === FROM_HELPER.pong) pong.resolve();
      },
      engine,
    );

    stdin.push(encodeFrame(TO_HELPER.ping, 0));
    await pong.promise;
    const start = nextStart();
    const req = encodeFrame(TO_HELPER.req, 7, jsonPayload(HEAD));
    stdin.push(req.slice(0, 5));
    stdin.push(
      Buffer.concat([req.slice(5), encodeFrame(TO_HELPER.reqBody, 7, new Uint8Array([1, 2]))]),
    );
    stdin.push(encodeFrame(TO_HELPER.reqBody, 7, new Uint8Array([3, 4])));
    expect(await start).toBe("start 7 POST 1,2,3,4");
    stdin.push(encodeFrame(TO_HELPER.credit, 7, u32Payload(512)));
    stdin.push(encodeFrame(TO_HELPER.abort, 7));
    stdin.push(encodeFrame(TO_HELPER.shutdown, 0));

    await done;
    expect(sent).toEqual([[FROM_HELPER.pong, 0]]);
    expect(calls).toEqual(["start 7 POST 1,2,3,4", "credit 7 512", "abort 7", "close"]);
  });

  test("passes WS_OPEN, WS_SEND and WS_CLOSE to the engine, and refuses a malformed socket head", async () => {
    const stdin = pipe();
    const { engine, calls } = recordingEngine();
    const sent: [FrameType, number, string][] = [];
    const done = serve(
      stdin.input,
      (type, id, payload) => sent.push([type, id, new TextDecoder().decode(payload)]),
      engine,
    );
    const head = {
      url: "wss://127.0.0.1/ws",
      headers: [["Pragma", "no-cache"]],
      order: ["Host", "Pragma"],
      target: "chrome154",
    };
    stdin.push(encodeFrame(TO_HELPER.wsOpen, 3, jsonPayload(head)));
    stdin.push(encodeFrame(TO_HELPER.wsSend, 3, new Uint8Array([2, 9, 8])));
    stdin.push(encodeFrame(TO_HELPER.wsClose, 3, jsonPayload({ code: 1000, reason: "bye" })));
    stdin.push(encodeFrame(TO_HELPER.wsOpen, 4, jsonPayload({ url: 1 })));
    stdin.push(encodeFrame(TO_HELPER.shutdown, 0));

    await done;
    expect(calls).toEqual([
      "wsOpen 3 wss://127.0.0.1/ws Host,Pragma",
      "wsSend 3 2 9,8",
      "wsClose 3 1000 bye",
      "close",
    ]);
    expect(sent).toEqual([
      [FROM_HELPER.wsClosed, 4, JSON.stringify({ code: 1006, reason: "malformed socket head" })],
    ]);
  });

  test("ends and closes the engine when stdin ends", async () => {
    const stdin = pipe();
    const { engine, calls } = recordingEngine();
    const done = serve(stdin.input, () => undefined, engine);
    stdin.end();

    await done;
    expect(calls).toEqual(["close"]);
  });
});
