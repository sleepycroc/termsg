import { describe, expect, test } from "bun:test";
import { ptr, toArrayBuffer, type Pointer } from "bun:ffi";
import { CURLE_AGAIN, WS } from "./curl.ts";
import { FROM_HELPER, type FrameType } from "./ipc.ts";
import { helperSockets, type SocketCurl } from "./sockets.ts";

const HEAD = { url: "wss://127.0.0.1/ws", headers: [], order: ["Host"], target: "chrome154" };

/** Writes `value` into a `size_t *` or `long *` out-parameter the code under test passed. */
const store = (out: Pointer, value: number) => {
  new BigUint64Array(toArrayBuffer(out, 0, 8))[0] = BigInt(value);
};

/**
 * The sockets over a curl whose `curl_ws_send` takes what `takes` says, call by call (a number of
 * bytes, or `CURLE_AGAIN` for none), and records the bytes it took; the upgrade answers 101.
 */
function setup(takes: (number | "again")[]) {
  const easy = ptr(new Uint8Array(8));
  const taken: number[][] = [];
  const asked: number[] = [];
  const released: string[] = [];
  const handle = () => ptr(new Uint8Array(8));
  const curl: SocketCurl = {
    curl_multi_add_handle: () => 0,
    curl_multi_remove_handle(_multi, removed) {
      released.push(`remove ${removed === easy}`);
      return 0;
    },
    curl_easy_init: () => easy,
    curl_easy_cleanup: (cleaned) => void released.push(`cleanup ${cleaned === easy}`),
    curl_easy_impersonate: () => 0,
    curl_easy_strerror: () => "",
    curl_slist_append: handle,
    curl_slist_free_all: () => undefined,
    curl_ws_recv: () => CURLE_AGAIN,
    curl_ws_send(_easy, buffer, length, sent) {
      asked.push(length);
      const take = takes.shift() ?? length;
      if (take === "again") {
        store(sent, 0);
        return CURLE_AGAIN;
      }
      taken.push([...new Uint8Array(toArrayBuffer(buffer, 0, take))]);
      store(sent, take);
      return 0;
    },
    termsg_setopt_long: () => 0,
    termsg_setopt_ptr: () => 0,
    termsg_getinfo(_easy, _info, out) {
      store(out, 101);
      return 0;
    },
  };
  const sent: FrameType[] = [];
  const sockets = helperSockets(curl, handle(), (type) => sent.push(type), {});
  sockets.open(1, HEAD);
  sockets.finished(Number(easy), 0);
  return { sockets, taken, asked, sent, released };
}

describe("the helper's socket close", () => {
  test("takes the handle out of the multi, cleans it up and leaves no open socket", () => {
    const s = setup([]);
    expect(s.sockets.size()).toBe(1);

    s.sockets.close(1, 1000, "");
    expect(s.released).toEqual(["remove true", "cleanup true"]);
    expect(s.sockets.size()).toBe(0);
    expect(s.sent).toEqual([FROM_HELPER.wsUp, FROM_HELPER.wsClosed]);
  });
});

describe("the helper's socket sends", () => {
  test("a partial send goes on at once, and CURLE_AGAIN leaves the rest for the next tick, from where it stopped", () => {
    const s = setup([4, "again", 3, 3]);
    const message = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    s.sockets.send(1, WS.binary, message);
    expect(s.asked).toEqual([10, 6]);
    s.sockets.tick();

    expect(s.asked).toEqual([10, 6, 6, 3]);
    expect(s.taken.flat()).toEqual([...message]);
    expect(s.sent).toEqual([FROM_HELPER.wsUp]);
  });

  test("a later message waits until the earlier one went out whole", () => {
    const s = setup(["again", "again", 2, 1]);

    s.sockets.send(1, WS.binary, Uint8Array.from([1, 2]));
    s.sockets.send(1, WS.binary, Uint8Array.from([3]));
    expect(s.asked).toEqual([2, 2]);
    s.sockets.tick();

    expect(s.taken).toEqual([[1, 2], [3]]);
  });
});
