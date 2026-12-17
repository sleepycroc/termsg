import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { messageUpdate } from "./realtime/fake-gateway.test-support.ts";
import {
  INBOX,
  messageOf,
  PAGE,
  startHarness,
  textOf,
  THREAD,
  type Harness,
} from "./realtime/harness.test-support.ts";

const PING_MS = 10_000;
const FIRST_BACKOFF_MS = 1_000;

let h: Harness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h.stop();
});

describe("instagram realtime", () => {
  test("connects with the page config, cookies and UA, and subscribes to the inbox database", async () => {
    await h.openLive();

    const [upgrade] = h.gateway.upgrades;
    expect(Object.fromEntries(upgrade?.query ?? [])).toMatchObject({
      "x-dgw-appid": "936619743392459",
      "x-dgw-appversion": "0",
      "x-dgw-authtype": "1:0",
      "x-dgw-version": "5",
      "x-dgw-uuid": "111",
      "x-dgw-tier": "prod",
      "x-dgw-deviceid": "device-qa-1",
    });
    expect(upgrade?.headers.get("cookie")).toBe(
      "sessionid=111%3Aabc%3A9; csrftoken=csrf-xyz; ds_user_id=111",
    );
    expect(upgrade?.headers.get("origin")).toBe("https://www.instagram.com");
    expect(h.mock.requestsTo(PAGE)[0]?.headers.get("cookie")).toContain("sessionid=");
    const request = JSON.parse(h.gateway.syncRequests[0] ?? "{}");
    expect(request).toMatchObject({ app_id: "936619743392459", request_id: 1, type: 1 });
    expect(JSON.parse(request.payload)).toMatchObject({
      database: 1,
      version: 9234001234567890,
      sync_params: '{"mailbox_sync":1}',
      last_applied_cursor: null,
    });
  });

  test("a pushed message reaches the open chat in under 1 s without any poll call", async () => {
    await h.openLive();
    const restCalls = h.mock.requests.length;
    const arrived = h.next();
    const pushedAt = performance.now();

    h.gateway.push(
      messageUpdate({
        threadKey: "17840001",
        messageId: "mid.1",
        senderId: "9222",
        ms: 5_000,
        text: "실시간 안녕",
      }),
    );
    const message = messageOf(await arrived);

    expect(performance.now() - pushedAt).toBeLessThan(1_000);
    expect(message).toMatchObject({
      chatId: "T1",
      id: "mid.1",
      sender: "Bob Kim",
      fromMe: false,
      text: "실시간 안녕",
      sentAt: new Date(5_000),
    });
    await h.gateway.reached("ack", 1);
    expect(h.gateway.acks).toEqual([7]);
    expect(h.mock.requests.length).toBe(restCalls);
    expect(h.mock.requestsTo(INBOX).length + h.mock.requestsTo(THREAD).length).toBe(2);
  });

  test("the owner's own message is marked as sent by the owner, and a repeat is dropped", async () => {
    await h.openLive();
    const update = messageUpdate({
      threadKey: "17840001",
      messageId: "mid.2",
      senderId: "9111",
      ms: 6_000,
      text: "me",
    });
    const arrived = h.next();

    h.gateway.push(update);
    h.gateway.push(update);
    h.gateway.push(
      messageUpdate({
        threadKey: "17840001",
        messageId: "mid.3",
        senderId: "9222",
        ms: 7_000,
        text: "next",
      }),
    );
    await arrived;
    await h.gateway.reached("ack", 3);

    expect(h.events.map(textOf)).toEqual(["me", "next"]);
    expect(messageOf(h.events[0] ?? { type: "error", error: new Error("none") })?.fromMe).toBe(
      true,
    );
  });

  test("a message for a thread termsg has not loaded reads the inbox once to place it", async () => {
    await h.openLive();
    h.mock.handle("GET", INBOX, () => ({
      status: "ok",
      viewer: { pk: 111, username: "owner.ig" },
      inbox: {
        threads: [
          {
            thread_id: "T9",
            thread_v2_id: "17840009",
            thread_title: "new chat",
            users: [{ pk: 333, username: "cy" }],
            items: [
              {
                item_id: "n1",
                user_id: 333,
                timestamp: "9000000",
                item_type: "text",
                text: "first",
              },
            ],
          },
        ],
        has_older: false,
      },
    }));
    const inboxReads = h.mock.requestsTo(INBOX).length;
    const arrived = h.next();

    h.gateway.push(
      messageUpdate({
        threadKey: "17840009",
        messageId: "mid.9",
        senderId: "9333",
        ms: 9_000,
        text: "first",
      }),
    );

    expect(textOf(await arrived)).toBe("first");
    expect(h.mock.requestsTo(INBOX).length).toBe(inboxReads + 1);
  });

  test("pings every 10 s, answers the gateway's ping, and reconnects after three missed pongs", async () => {
    h.gateway.answerPings = false;
    await h.openLive();
    h.gateway.send({ kind: "ping" });
    await h.gateway.reached("pong", 1);

    for (let ping = 1; ping <= 3; ping += 1) {
      (await h.mock.waits.take(PING_MS))();
      await h.gateway.reached("ping", ping);
    }
    (await h.mock.waits.take(PING_MS))();
    await h.gateway.reached("closed", 1);
    (await h.mock.waits.take(FIRST_BACKOFF_MS))();

    await h.gateway.reached("sync", 2);
    expect(h.gateway.count("ping")).toBe(3);
  });
});
