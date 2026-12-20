import { describe, expect, test } from "bun:test";
import type { SocketEvents } from "../realtime/socket.ts";
import { helperClient } from "./client.ts";
import { WS } from "./curl.ts";
import { fakeHelper, manualClock, type FakeHelper } from "./fake-helper.test-support.ts";
import { FROM_HELPER, jsonPayload, readJson, TO_HELPER } from "./ipc.ts";
import { HELPER_STOPPED_TEXT } from "./texts.ts";

const HEAD = { url: "wss://127.0.0.1/ws", headers: [], order: ["Host"], target: "chrome154" };

function setup() {
  const helpers: FakeHelper[] = [];
  const time = manualClock();
  let spawned: ((helper: FakeHelper) => void) | undefined;
  const client = helperClient({
    spawn: () => {
      const helper = fakeHelper(100 + helpers.length);
      helpers.push(helper);
      spawned?.(helper);
      return helper;
    },
    clock: time.clock,
  });
  const seen: string[] = [];
  const closed = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  const events: SocketEvents = {
    open() {
      seen.push("open");
      opened.resolve();
    },
    message: (data) => void seen.push(`message ${new TextDecoder().decode(data)}`),
    error: (message) => void seen.push(`error ${message}`),
    close(code, reason) {
      seen.push(`close ${code} ${reason}`);
      closed.resolve();
    },
  };
  return {
    client,
    helpers,
    time,
    seen,
    events,
    closed: closed.promise,
    opened: opened.promise,
    nextSpawn: () => new Promise<FakeHelper>((resolve) => (spawned = resolve)),
  };
}

describe("the helper client's sockets", () => {
  test("hands WS_UP, WS_MSG and WS_CLOSED to the events, and sends binary messages", async () => {
    const s = setup();
    const socket = s.client.socket(HEAD, s.events);
    const helper = s.helpers[0] ?? fakeHelper(-1);
    const open = await helper.frame(TO_HELPER.wsOpen);
    expect(readJson(open.payload)).toEqual(HEAD);

    helper.reply(FROM_HELPER.wsUp, open.id, jsonPayload({ status: 101 }));
    helper.reply(FROM_HELPER.wsMsg, open.id, new TextEncoder().encode("hi"));
    socket.send(new Uint8Array([7, 8]));
    expect([...(await helper.frame(TO_HELPER.wsSend)).payload]).toEqual([WS.binary, 7, 8]);
    helper.reply(
      FROM_HELPER.wsClosed,
      open.id,
      jsonPayload({ code: 4003, reason: "unauthorized" }),
    );
    await s.closed;

    expect(s.seen).toEqual(["open", "message hi", "close 4003 unauthorized"]);
  });

  test("termsg's close sends WS_CLOSE with its code, and nothing after it", async () => {
    const s = setup();
    const socket = s.client.socket(HEAD, s.events);
    const helper = s.helpers[0] ?? fakeHelper(-1);
    const open = await helper.frame(TO_HELPER.wsOpen);
    socket.close(1000);
    socket.send(new Uint8Array([1]));

    const close = await helper.frame(TO_HELPER.wsClose);
    expect({ id: close.id, close: readJson(close.payload) }).toEqual({
      id: open.id,
      close: { code: 1000, reason: "" },
    });
    expect(helper.received.filter((f) => f.type === TO_HELPER.wsSend)).toEqual([]);
  });

  test("a close before the helper runs cancels the socket: no WS_OPEN is ever sent", async () => {
    const s = setup();
    s.client.socket(HEAD, s.events).close(1000);
    // A second socket opened after it goes the same way, so its WS_OPEN comes after any of the first's.
    s.client.socket({ ...HEAD, url: "wss://127.0.0.1/second" }, s.events);
    const helper = s.helpers[0] ?? fakeHelper(-1);
    await helper.frame(TO_HELPER.wsOpen);

    const opens = helper.received.filter((f) => f.type === TO_HELPER.wsOpen);
    expect(opens.map((f) => readJson(f.payload))).toEqual([
      { ...HEAD, url: "wss://127.0.0.1/second" },
    ]);
    expect(helper.received.map((f) => f.type)).not.toContain(TO_HELPER.wsClose);
  });

  test("a crash ends an open socket with 1006 and the stopped text, and the new helper never reopens it", async () => {
    const s = setup();
    s.client.socket(HEAD, s.events);
    const first = s.helpers[0] ?? fakeHelper(-1);
    const open = await first.frame(TO_HELPER.wsOpen);
    first.reply(FROM_HELPER.wsUp, open.id, jsonPayload({ status: 101 }));
    await s.opened;
    const waited = s.time.waited();
    first.exit(1);
    await s.closed;
    await waited;
    const second = s.nextSpawn();
    s.time.release();
    const respawned = await second;

    expect(s.seen).toEqual(["open", `close 1006 ${HELPER_STOPPED_TEXT}`]);
    expect(respawned.received.map((f) => f.type)).toEqual([TO_HELPER.ping]);
  });
});
