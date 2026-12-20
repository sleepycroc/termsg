import { describe, expect, test } from "bun:test";
import { ptr } from "bun:ffi";
import { PAUSE_CONT, WRITEFUNC_PAUSE } from "./curl.ts";
import { curlEngine, STREAM_CREDIT, type EngineCurl } from "./engine.ts";
import { FROM_HELPER, type FrameType } from "./ipc.ts";

const HEAD = {
  method: "GET",
  url: "https://127.0.0.1/big",
  headers: [["sec-fetch-mode", "navigate"]] as const,
  target: "chrome154",
  bodyLength: 0,
};
const encode = (text: string) => new TextEncoder().encode(text);

/**
 * The engine over a curl that records `curl_easy_pause` and does nothing else; the test calls the
 * engine's write and header callbacks itself, the way curl would from `curl_multi_perform`.
 */
function setup() {
  const pauses: number[] = [];
  const handle = () => ptr(new Uint8Array(8));
  const curl: EngineCurl = {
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
    curl_easy_pause: (_easy, action) => {
      pauses.push(action);
      return 0;
    },
    curl_easy_strerror: () => "",
    curl_slist_append: handle,
    curl_slist_free_all: () => undefined,
    termsg_setopt_long: () => 0,
    termsg_setopt_ptr: () => 0,
    termsg_setopt_off: () => 0,
    termsg_multi_setopt_long: () => 0,
  };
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
  engine.start(1, HEAD, new Uint8Array(0));
  header(1, encode("HTTP/2 200\r\n"));
  header(1, encode("\r\n"));
  return { engine, write, pauses, sent };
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
