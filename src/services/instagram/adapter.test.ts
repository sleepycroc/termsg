import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Adapter, AdapterContext } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, messageId } from "../../core/types.ts";
import { createInstagramAdapter } from "./adapter.ts";
import {
  COOKIES,
  inbox,
  startInstagramMock,
  tempContext,
  thread,
  type InstagramMock,
} from "./mock.test-support.ts";
import { IG_PROFILE } from "./profile.ts";

const INBOX = "/api/v1/direct_v2/inbox/";
const SEND = "/api/v1/direct_v2/threads/broadcast/text/";

let mock: InstagramMock;
let ctx: AdapterContext & { cleanup(): Promise<void> };
let adapter: Adapter;

beforeEach(async () => {
  mock = startInstagramMock();
  ctx = await tempContext();
  adapter = createInstagramAdapter(ctx, mock.options);
});

afterEach(async () => {
  await adapter.close();
  await mock.stop();
  await ctx.cleanup();
});

describe("instagram adapter", () => {
  test("pages the inbox with the mobile profile, host, headers and cookie string", async () => {
    mock.handle("GET", INBOX, ({ query }) =>
      query["cursor"] === undefined
        ? inbox([thread("T1", [{ id: "1", user: "222", second: 10, text: "hi" }])], {
            has_older: true,
            oldest_cursor: "c1",
          })
        : inbox([thread("T2", [], { read_state: 1 })]),
    );

    const chats = await adapter.listChats();

    expect(chats.map((c) => [c.id, c.title, c.unread, c.lastMessage?.text])).toEqual([
      ["T1", "title-T1", 0, "hi"],
      ["T2", "title-T2", 1, undefined],
    ]);
    expect(mock.requests.map((r) => r.query)).toEqual([
      { limit: "20", thread_message_limit: "5" },
      { limit: "20", thread_message_limit: "5", cursor: "c1" },
    ]);
    for (const request of mock.requests) {
      expect(request.target.origin).toBe("https://i.instagram.com");
      expect(Object.fromEntries(request.headers)).toMatchObject({
        "user-agent": IG_PROFILE.userAgent,
        "x-ig-app-id": "567067343352427",
        "x-ig-capabilities": IG_PROFILE.capabilities,
        "x-ig-connection-type": "WIFI",
        "x-csrftoken": COOKIES.csrftoken,
        cookie: `sessionid=${COOKIES.sessionid}; csrftoken=${COOKIES.csrftoken}; ds_user_id=111`,
      });
    }
  });

  test("maps thread items oldest first, labels non-text items and pages with the cursor", async () => {
    mock.handle("GET", "/api/v1/direct_v2/threads/T1/", ({ query }) =>
      query["cursor"] === undefined
        ? {
            status: "ok",
            thread: thread(
              "T1",
              [
                { id: "1", user: "222", second: 1, text: "hello" },
                { id: "2", user: "111", second: 2, text: "hey" },
                {
                  id: "3",
                  user: "222",
                  second: 3,
                  type: "media",
                  extra: { media: { media_type: 1 } },
                },
                {
                  id: "4",
                  user: "222",
                  second: 4,
                  type: "media",
                  extra: { media: { media_type: 2 } },
                },
                {
                  id: "5",
                  user: "222",
                  second: 5,
                  type: "link",
                  extra: { link: { text: "a.io" } },
                },
                { id: "6", user: "222", second: 6, type: "clip" },
                { id: "7", user: "222", second: 7, type: "brand_new_type" },
              ],
              { has_older: true, oldest_cursor: "older-1" },
            ),
          }
        : {
            status: "ok",
            thread: thread("T1", [{ id: "0", user: "222", second: 0, text: "first" }]),
          },
    );

    const page = await adapter.fetchMessages(chatId("T1"), { limit: 7 });
    const older = await adapter.fetchMessages(chatId("T1"), { limit: 7, before: messageId("1") });
    const end = await adapter.fetchMessages(chatId("T1"), { limit: 7, before: messageId("0") });

    expect(page.map((m) => [m.id, m.sender, m.fromMe, m.text])).toEqual([
      ["1", "Bob Kim", false, "hello"],
      ["2", "나", true, "hey"],
      ["3", "Bob Kim", false, "[사진]"],
      ["4", "Bob Kim", false, "[동영상]"],
      ["5", "Bob Kim", false, "[링크] a.io"],
      ["6", "Bob Kim", false, "[릴스]"],
      ["7", "Bob Kim", false, "[지원하지 않는 메시지]"],
    ]);
    expect(page[0]?.sentAt).toEqual(new Date(1000));
    expect(older.map((m) => m.text)).toEqual(["first"]);
    expect(end).toEqual([]);
    expect(mock.requests.map((r) => r.query)).toEqual([
      { limit: "7" },
      { limit: "7", cursor: "older-1" },
    ]);
  });

  test("sends one form with the install uuid and one fresh idempotency token per send", async () => {
    mock.handle("POST", SEND, ({ form }) => ({
      status: "ok",
      payload: { item_id: `item-${form["text"]}`, timestamp: "5000000" },
    }));

    const first = await adapter.send(chatId("T1"), "one");
    await adapter.send(chatId("T1"), "two");

    const forms = mock.requestsTo(SEND).map((r) => r.form);
    const uuid = (await Bun.file(join(ctx.stateDir, "device-uuid")).text()).trim();
    expect(forms.map((f) => [f["_uuid"], f["action"], f["thread_ids"], f["text"]])).toEqual([
      [uuid, "send_item", '["T1"]', "one"],
      [uuid, "send_item", '["T1"]', "two"],
    ]);
    const tokens = forms.map((f) => [
      f["client_context"],
      f["mutation_token"],
      f["offline_threading_id"],
    ]);
    for (const [context, mutation, offline] of tokens) {
      expect(context).toMatch(/^\d+$/);
      expect([mutation, offline]).toEqual([context, context]);
    }
    expect(tokens[0]?.[0]).not.toBe(tokens[1]?.[0]);
    expect(first).toEqual({
      service: "instagram",
      chatId: chatId("T1"),
      id: messageId("item-one"),
      sender: "나",
      fromMe: true,
      text: "one",
      sentAt: new Date(5000),
    });
  });

  test("keeps the install uuid across adapters sharing a stateDir", async () => {
    mock.handle("POST", SEND, () => ({ status: "ok", payload: { item_id: "x" } }));
    await adapter.send(chatId("T1"), "a");
    await createInstagramAdapter(ctx, mock.options).send(chatId("T1"), "b");

    const [a, b] = mock.requestsTo(SEND).map((r) => r.form["_uuid"]);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toBe(a);
  });

  test("a send answered with status other than ok is not_sent and is not retried", async () => {
    mock.handle("POST", SEND, () => ({ status: "fail", message: "thread not found" }));

    const error = await rejection(adapter.send(chatId("T1"), "x"));

    expect(error).toMatchObject({ kind: "not_sent" });
    expect(mock.requestsTo(SEND)).toHaveLength(1);
  });

  test("a send accepted without payload.item_id is uncertain", async () => {
    mock.handle("POST", SEND, () => ({ status: "ok", payload: {} }));
    expect(await rejection(adapter.send(chatId("T1"), "x"))).toMatchObject({ kind: "uncertain" });
  });

  test.each(["checkpoint_required", "login_required", "challenge_required"])(
    "%s becomes an auth error that asks to reconnect",
    async (code) => {
      mock.handle("GET", INBOX, () =>
        Response.json({ status: "fail", message: code }, { status: 400 }),
      );

      const error = await rejection(adapter.listChats());

      expect(error).toMatchObject({ kind: "auth" });
      expect(String(error)).toContain("reconnect");
    },
  );

  test("HTTP 403 keeps the response message for the owner to report", async () => {
    mock.handle("GET", INBOX, () =>
      Response.json({ status: "fail", message: "Please wait a few minutes" }, { status: 403 }),
    );
    const error = await rejection(adapter.listChats());
    expect(error).toMatchObject({ kind: "unavailable" });
    expect(String(error)).toContain("Please wait a few minutes");
  });
});
