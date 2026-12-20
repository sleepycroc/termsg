import { describe, expect, test } from "bun:test";
import { ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { CURLE_AGAIN, MSG_DONE, MSG_OFFSETS, OPT, PAUSE_CONT, WRITEFUNC_PAUSE } from "./curl.ts";
import { curlEngine, STREAM_CREDIT, type EngineCurl } from "./engine.ts";
import { FROM_HELPER, type FrameType } from "./ipc.ts";

const HEAD = {
  method: "GET",
  url: "https://127.0.0.1/big",
  headers: [["sec-fetch-mode", "navigate"]] as const,
  target: "chrome154",
  bodyLength: 0,
  weight: 256,
};
const encode = (text: string) => new TextEncoder().encode(text);

const handle = () => ptr(new Uint8Array(8));

/** A curl that does nothing and succeeds, with some calls replaced. */
const fakeCurl = (overrides: Partial<EngineCurl>): EngineCurl => ({
  curl_multi_init: handle,
  curl_multi_cleanup: () => 0,
  curl_multi_add_handle: () => 0,
  curl_multi_remove_handle: () => 0,
  curl_multi_perform: () => 0,
  curl_multi_poll: () => 0,
  curl_multi_info_read: () => null,
  curl_easy_init: handle,
  curl_easy_cleanup: () => undefined,
  curl_easy_impersonate: () => 0,
  curl_easy_pause: () => 0,
  curl_easy_strerror: () => "",
  curl_slist_append: handle,
  curl_slist_free_all: () => undefined,
  termsg_setopt_long: () => 0,
  termsg_setopt_ptr: () => 0,
  termsg_setopt_off: () => 0,
  termsg_multi_setopt_long: () => 0,
  termsg_getinfo: () => 0,
  curl_ws_recv: () => 0,
  curl_ws_send: () => 0,
  ...overrides,
});

/**
 * The engine over a curl that records `curl_easy_pause` and does nothing else; the test calls the
 * engine's write and header callbacks itself, the way curl would from `curl_multi_perform`.
 */
function setup(head = HEAD) {
  const pauses: number[] = [];
  const longs: [number, number][] = [];
  const curl = fakeCurl({
    curl_easy_pause: (_easy, action) => {
      pauses.push(action);
      return 0;
    },
    termsg_setopt_long: (_easy, option, value) => {
      longs.push([option, value]);
      return 0;
    },
  });
  const handlers: ((id: number, bytes: Uint8Array) => number)[] = [];
  const sent: FrameType[] = [];
  const engine = curlEngine(
    curl,
    (type) => sent.push(type),
    {},
    (handler) => {
      handlers.push(handler);
      return { ptr: null, close: () => undefined };
    },
  );
  const [write = () => -1, header = () => -1] = handlers;
  engine.start(1, head, new Uint8Array(0));
  header(1, encode("HTTP/2 200\r\n"));
  header(1, encode("\r\n"));
  return { engine, write, pauses, sent, longs };
}

describe("the helper engine's stream credit", () => {
  test("pauses exactly when the credit is used up, and resumes only after a CREDIT", () => {
    const s = setup();
    const half = new Uint8Array(STREAM_CREDIT / 2);

    expect(s.write(1, half)).toBe(half.length);
    expect(s.write(1, half)).toBe(half.length);
    expect(s.write(1, new Uint8Array(1))).toBe(WRITEFUNC_PAUSE);
    expect(s.write(1, new Uint8Array(1))).toBe(WRITEFUNC_PAUSE);
    expect(s.pauses).toEqual([]);

    s.engine.credit(1, 2);
    expect(s.pauses).toEqual([PAUSE_CONT]);
    expect(s.write(1, new Uint8Array(1))).toBe(1);
    expect(s.sent.filter((type) => type === FROM_HELPER.resChunk)).toHaveLength(3);
  });

  test("a CREDIT for a transfer that never paused resumes nothing", () => {
    const s = setup();
    s.write(1, new Uint8Array(10));
    s.engine.credit(1, 10);

    expect(s.pauses).toEqual([]);
  });
});

describe("the helper engine's sockets", () => {
  test("a closed socket leaves the multi, is cleaned up, and the loop goes idle", () => {
    const easy = ptr(new Uint8Array(8));
    const message = new Uint8Array(24);
    const view = new DataView(message.buffer);
    view.setInt32(MSG_OFFSETS.msg, MSG_DONE, true);
    view.setBigUint64(MSG_OFFSETS.easy, BigInt(easy), true);
    view.setInt32(MSG_OFFSETS.result, 0, true);
    const calls: string[] = [];
    let finished = false;
    const curl = fakeCurl({
      curl_easy_init: () => easy,
      curl_multi_add_handle(_multi, added) {
        calls.push(`add ${added === easy}`);
        return 0;
      },
      curl_multi_remove_handle(_multi, removed) {
        calls.push(`remove ${removed === easy}`);
        return 0;
      },
      curl_easy_cleanup: (cleaned) => void calls.push(`cleanup ${cleaned === easy}`),
      curl_multi_info_read: () => {
        if (finished) return null;
        finished = true;
        return ptr(message);
      },
      termsg_getinfo: (_easy, _info, out: Pointer) => {
        new BigInt64Array(toArrayBuffer(out, 0, 8))[0] = 101n;
        return 0;
      },
      curl_ws_recv: () => CURLE_AGAIN,
    });
    const sent: FrameType[] = [];
    const engine = curlEngine(
      curl,
      (type) => sent.push(type),
      {},
      () => ({
        ptr: null,
        close: () => undefined,
      }),
    );
    engine.wsOpen(1, {
      url: "wss://127.0.0.1/ws",
      headers: [],
      order: ["Host"],
      target: "chrome154",
    });

    expect(engine.step(0)).toBe(true);
    expect(sent).toEqual([FROM_HELPER.wsUp]);
    engine.wsClose(1, 1000, "");

    expect(calls).toEqual(["add true", "remove true", "cleanup true"]);
    expect(sent).toEqual([FROM_HELPER.wsUp, FROM_HELPER.wsClosed]);
    expect(engine.step(0)).toBe(false);
  });
});

describe("the helper engine's stream priority", () => {
  test("gives each stream the request's weight, exclusive, after the target's defaults", () => {
    const { longs } = setup({ ...HEAD, weight: 220 });

    expect(longs.filter(([option]) => option === OPT.streamWeight)).toEqual([
      [OPT.streamWeight, 220],
    ]);
    expect(longs.filter(([option]) => option === OPT.streamExclusive)).toEqual([
      [OPT.streamExclusive, 1],
    ]);
  });
});
