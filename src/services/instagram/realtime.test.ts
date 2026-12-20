import { afterEach, describe, expect, test } from "bun:test";
import { COOKIES } from "./mock.test-support.ts";
import {
  messageDelta,
  operation,
  type PushedMessage,
} from "./realtime/fake-gateway.test-support.ts";
import {
  GRAPHQL,
  INBOX,
  MAILBOX_SEQ,
  messageOf,
  PAGE,
  startHarness,
  textOf,
  THREAD,
  type Harness,
} from "./realtime/harness.test-support.ts";

const PING_MS = 10_000;
const FIRST_BACKOFF_MS = 1_000;
const BOB = { threadKey: "17840001", senderId: "9222" } as const;
const push = (
  h: Harness,
  message: Omit<PushedMessage, "threadKey" | "senderId"> & Partial<PushedMessage>,
) => h.gateway.respond([operation.delta(messageDelta({ ...BOB, ...message }))]);

let h: Harness;

afterEach(async () => {
  await h.stop();
});

const streamInit = (index: number) => {
  const outer = JSON.parse(h.gateway.syncRequests[index] ?? "{}");
  return {
    outer,
    query: JSON.parse(outer.payload),
    params: JSON.parse(JSON.parse(outer.payload).sync_params),
  };
};

describe("instagram realtime", () => {
  test("asks the mailbox for its sequence id, then subscribes from it on the Instagram socket", async () => {
    h = await startHarness();
    await h.openLive();

    const [upgrade] = h.gateway.upgrades;
    expect(Object.fromEntries(upgrade?.query ?? [])).toEqual({
      "x-dgw-appid": "936619743392459",
      "x-dgw-appversion": "0",
      "x-dgw-authtype": "6:0",
      "x-dgw-version": "5",
      "x-dgw-uuid": "17841400000000111",
      "x-dgw-tier": "prod",
      "x-dgw-deviceid": "device-qa-1",
    });
    expect(upgrade?.headers.get("cookie")).toBe(
      "sessionid=111%3Aabc%3A9; csrftoken=csrf-xyz; ds_user_id=111",
    );
    expect(upgrade?.headers.get("origin")).toBe("https://www.instagram.com");
    const [mailbox] = h.mock.requestsTo(GRAPHQL);
    expect(mailbox?.form).toMatchObject({
      doc_id: "27262915580045003",
      fb_api_req_friendly_name: "PolarisDirectInboxQuery",
      fb_dtsg: "dtsg-qa",
      lsd: "lsd-qa",
      __user: "17841400000000111",
      av: "9111",
    });
    expect(JSON.parse(mailbox?.form["variables"] ?? "{}")).toMatchObject({
      device_id_for_iris_subscription: "device-qa-1",
    });
    expect(mailbox?.headers.get("x-csrftoken")).toBe("csrf-xyz");
    const { outer, query, params } = streamInit(0);
    expect(outer).toMatchObject({
      app_id: "936619743392459",
      device_id: "device-qa-1",
      request_id: 4,
      type: 2,
    });
    expect(query).toMatchObject({ database: 223, version: "-3", epoch_id: 0, failure_count: 0 });
    expect(JSON.parse(query.last_applied_cursor)).toEqual({ seq_id: Number(MAILBOX_SEQ) });
    expect(params).toMatchObject({
      user_agent: "WMI Web",
      prevalidated_graphql_doc_id: "27931342966497053",
    });
  });

  test("sends the stored browser user agent on the page load, the mailbox query and the socket", async () => {
    h = await startHarness({ userAgent: "Mozilla/5.0 QA-Browser/1.0" });
    await h.openLive();

    expect(h.gateway.upgrades[0]?.headers.get("user-agent")).toBe("Mozilla/5.0 QA-Browser/1.0");
    expect(h.mock.requestsTo(PAGE)[0]?.headers.get("user-agent")).toBe(
      "Mozilla/5.0 QA-Browser/1.0",
    );
    expect(h.mock.requestsTo(GRAPHQL)[0]?.headers.get("user-agent")).toBe(
      "Mozilla/5.0 QA-Browser/1.0",
    );
  });

  test("the socket, the page and GraphQL send the stored browser jar as their one Cookie", async () => {
    const jar = { ...COOKIES, ig_nrcb: "1", ps_n: "1" };
    h = await startHarness({ userAgent: "Mozilla/5.0 QA", cookieJar: JSON.stringify(jar) });
    await h.openLive();

    const header = Object.entries(jar)
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
    expect(h.gateway.upgrades[0]?.headers.get("cookie")).toBe(header);
    expect(h.mock.requestsTo(PAGE)[0]?.headers.get("cookie")).toBe(header);
    expect(h.mock.requestsTo(GRAPHQL)[0]?.headers.get("cookie")).toBe(header);
  });

  test("the socket's upgrade sends the login browser's stored accept-language (#97)", async () => {
    const values = { navigationAccept: "text/html", acceptLanguage: "ko-KR,ko;q=0.9,en;q=0.7" };
    h = await startHarness({ userAgent: "Mozilla/5.0 QA", headerValues: JSON.stringify(values) });
    await h.openLive();

    expect(h.gateway.upgrades[0]?.headers.get("accept-language")).toBe(values.acceptLanguage);
    expect(h.mock.requestsTo(PAGE)[0]?.headers.get("accept-language")).toBe(values.acceptLanguage);
  });

  test("a pushed message reaches the open chat in under 1 s without any poll call", async () => {
    h = await startHarness();
    await h.openLive();
    const restCalls = h.mock.requests.length;
    const arrived = h.next();
    const pushedAt = performance.now();

    push(h, { messageId: "mid.1", ms: 5_000, text: "실시간 안녕" });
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
    await h.gateway.reached("ack", 2);
    expect(h.gateway.acks).toEqual([1, 7]);
    expect(h.mock.requests.length).toBe(restCalls);
    expect(h.mock.requestsTo(INBOX).length + h.mock.requestsTo(THREAD).length).toBe(2);
  });

  test("the owner's own message is marked as sent by the owner, and a repeat is dropped", async () => {
    h = await startHarness();
    await h.openLive();
    const arrived = h.next();

    push(h, { senderId: "9111", messageId: "mid.2", ms: 6_000, text: "me" });
    push(h, { senderId: "9111", messageId: "mid.2", ms: 6_000, text: "me" });
    push(h, { messageId: "mid.3", ms: 7_000, text: "next" });
    await arrived;
    await h.gateway.reached("ack", 4);

    expect(h.events.map(textOf)).toEqual(["me", "next"]);
    expect(h.events[0]?.type === "message" && h.events[0].message.fromMe).toBe(true);
  });

  test("reconnects from the newest delta's sequence id; a resnapshot asks the mailbox again", async () => {
    h = await startHarness();
    await h.openLive();
    const arrived = h.next();
    push(h, { messageId: "mid.9", ms: 9_000, text: "x", seq: 777n });
    await arrived;

    h.gateway.drop();
    (await h.mock.waits.take(FIRST_BACKOFF_MS))();
    await h.gateway.reached("sync", 2);
    h.gateway.respond([operation.resnapshot("cursor too old")]);
    (await h.mock.waits.take(FIRST_BACKOFF_MS))();
    await h.gateway.reached("sync", 3);

    expect(JSON.parse(streamInit(1).query.last_applied_cursor)).toEqual({ seq_id: 777 });
    expect(streamInit(1).outer.request_id).toBe(5);
    expect(JSON.parse(streamInit(2).query.last_applied_cursor)).toEqual({
      seq_id: Number(MAILBOX_SEQ),
    });
    expect(h.mock.requestsTo(GRAPHQL)).toHaveLength(2);
  });

  test("a message for a thread termsg has not loaded reads the inbox once to place it", async () => {
    h = await startHarness();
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

    push(h, {
      threadKey: "17840009",
      senderId: "9333",
      messageId: "mid.9",
      ms: 9_000,
      text: "first",
    });

    expect(textOf(await arrived)).toBe("first");
    expect(h.mock.requestsTo(INBOX).length).toBe(inboxReads + 1);
  });

  test("pings every 10 s, answers the gateway's ping, and reconnects after three missed pongs", async () => {
    h = await startHarness();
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
