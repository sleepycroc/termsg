import { describe, expect, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { helperClient } from "./client.ts";
import { fakeHelper, manualClock, type FakeHelper } from "./fake-helper.test-support.ts";
import { FROM_HELPER, jsonPayload, readU32, TO_HELPER } from "./ipc.ts";
import { HELPER_STOPPED_TEXT } from "./texts.ts";

const HEAD = {
  method: "GET",
  url: "https://127.0.0.1/",
  headers: [],
  target: "chrome154",
  bodyLength: 0,
  weight: 256,
};
const OK = jsonPayload({ status: 200, httpVersion: "2", headers: ["content-type: text/plain"] });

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
  return {
    client,
    helpers,
    time,
    helper: (n = 0) => helpers[n] ?? fakeHelper(-1),
    nextSpawn: () => new Promise<FakeHelper>((resolve) => (spawned = resolve)),
  };
}

describe("the helper client", () => {
  test("gives credit back only as the body is read", async () => {
    const s = setup();
    const pending = s.client.request(HEAD, new Uint8Array(0), null);
    const req = await s.helper().frame(TO_HELPER.req);
    s.helper().reply(FROM_HELPER.resHead, req.id, OK);
    const response = await pending;
    s.helper().reply(FROM_HELPER.resChunk, req.id, new Uint8Array(3));
    s.helper().reply(FROM_HELPER.resChunk, req.id, new Uint8Array(5));
    const reader = response.body?.getReader();

    await reader?.read();
    expect(
      s
        .helper()
        .received.filter((f) => f.type === TO_HELPER.credit)
        .map((f) => readU32(f.payload)),
    ).toEqual([3]);
    await reader?.read();
    s.helper().reply(FROM_HELPER.resEnd, req.id);
    expect((await reader?.read())?.done).toBe(true);
    expect(
      s
        .helper()
        .received.filter((f) => f.type === TO_HELPER.credit)
        .map((f) => readU32(f.payload)),
    ).toEqual([3, 5]);
  });

  test("an abort before the head rejects with the signal's reason and tells the helper", async () => {
    const s = setup();
    const controller = new AbortController();
    const pending = s.client.request(HEAD, new Uint8Array(0), controller.signal);
    const req = await s.helper().frame(TO_HELPER.req);
    const reason = new Error("stop now");
    controller.abort(reason);

    expect(await rejection(pending)).toBe(reason);
    expect((await s.helper().frame(TO_HELPER.abort)).id).toBe(req.id);
  });

  test("an abort mid-body errors the stream", async () => {
    const s = setup();
    const controller = new AbortController();
    const pending = s.client.request(HEAD, new Uint8Array(0), controller.signal);
    const req = await s.helper().frame(TO_HELPER.req);
    s.helper().reply(FROM_HELPER.resHead, req.id, OK);
    const response = await pending;
    const reason = new Error("gone");
    controller.abort(reason);

    expect(await rejection(response.text())).toBe(reason);
    expect((await s.helper().frame(TO_HELPER.abort)).id).toBe(req.id);
  });

  test("a crash rejects every pending request as network and replays none", async () => {
    const s = setup();
    const pending = s.client.request({ ...HEAD, method: "POST" }, new Uint8Array([1]), null);
    await s.helper().frame(TO_HELPER.reqBody);
    s.helper().exit(1);

    expect(await rejection(pending)).toMatchObject({
      kind: "network",
      message: HELPER_STOPPED_TEXT,
    });
    expect(s.time.asked).toEqual([1_000]);
    const respawn = s.nextSpawn();
    s.time.release();
    const second = await respawn;
    await second.frame(TO_HELPER.ping);
    expect(second.received.map((f) => f.type)).toEqual([TO_HELPER.ping]);
  });

  test("three missed pongs kill the helper and respawn it with a doubling backoff", async () => {
    const s = setup();
    const ready = s.client.ready();
    s.helper().reply(FROM_HELPER.pong, 0);
    await ready;
    const pings = (n: number) =>
      s.helpers[n]?.received.filter((f) => f.type === TO_HELPER.ping).length;

    s.time.tick();
    s.time.tick();
    s.time.tick();
    expect(pings(0)).toBe(4);
    expect(s.helper(0).signals).toEqual([]);
    const first = s.time.waited();
    s.time.tick();
    expect(s.helper(0).signals).toEqual(["SIGKILL"]);
    expect(await first).toBe(1_000);

    const respawn = s.nextSpawn();
    s.time.release();
    await (await respawn).frame(TO_HELPER.ping);
    s.time.tick();
    s.time.tick();
    s.time.tick();
    const second = s.time.waited();
    s.time.tick();
    expect(s.helper(1).signals).toEqual(["SIGKILL"]);
    expect(await second).toBe(2_000);
  });

  test("a pong starts the missed count over, so only three unanswered pings in a row kill", async () => {
    const s = setup();
    const ready = s.client.ready();
    s.helper().reply(FROM_HELPER.pong, 0);
    await ready;
    s.time.tick();
    s.time.tick();
    const pending = s.client.request(HEAD, new Uint8Array(0), null);
    const req = await s.helper().frame(TO_HELPER.req);
    // Frames are read in order: once the head has resolved the request, the pong was read too.
    s.helper().reply(FROM_HELPER.pong, 0);
    s.helper().reply(FROM_HELPER.resHead, req.id, OK);
    await pending;

    s.time.tick();
    s.time.tick();
    s.time.tick();
    expect(s.helper().signals).toEqual([]);
    s.time.tick();
    expect(s.helper().signals).toEqual(["SIGKILL"]);
  });

  test("close sends SHUTDOWN, closes stdin and kills that PID only after the grace", async () => {
    const s = setup();
    expect(s.helpers).toHaveLength(0);
    const ready = s.client.ready();
    s.helper().reply(FROM_HELPER.pong, 0);
    await ready;

    const closed = s.client.close();
    await s.helper().frame(TO_HELPER.shutdown);
    expect(s.helper().signals).toEqual(["EOF"]);
    expect(s.time.asked).toEqual([2_000]);
    s.time.release();
    await closed;
    expect(s.helper().signals).toEqual(["EOF", "SIGKILL"]);
  });

  test("a start failure the helper reports is the D9 helper text", async () => {
    const s = setup();
    const ready = s.client.ready();
    s.helper().reply(FROM_HELPER.err, 0, jsonPayload({ curlCode: -1, message: "tcc: error" }));

    expect(await rejection(ready)).toMatchObject({
      kind: "unavailable",
      message: "인스타 네트워크 도우미를 시작하지 못했어요: tcc: error",
    });
    expect(s.helper().received.map((f) => f.type)).toEqual([TO_HELPER.ping]);
  });
});
