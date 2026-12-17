import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, messageId } from "../../core/types.ts";
import { createSlackAdapter } from "./adapter.ts";
import { context, startSlackMock, type SlackMock } from "./mock.test-support.ts";

const USER_TOKEN = "xoxp-owner";
const NAMES: Readonly<Record<string, string>> = { U1: "나", U2: "Bob", U3: "Carol" };

let mock: SlackMock;
let adapter: Adapter;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
  mock.handle("users.info", ({ user = "" }) => ({
    ok: true,
    user: { name: user.toLowerCase(), profile: { display_name: NAMES[user] ?? "" } },
  }));
  adapter = createSlackAdapter(context({ userToken: USER_TOKEN }), mock.options());
});

afterEach(async () => {
  await adapter.close();
  await mock.stop();
});

describe("slack adapter", () => {
  test("lists joined conversations across cursor pages with readable titles", async () => {
    mock.handle("conversations.list", ({ cursor }) =>
      cursor === undefined
        ? {
            ok: true,
            channels: [
              { id: "C1", name: "general", is_member: true },
              { id: "C2", name: "random", is_member: false },
              { id: "D1", is_im: true, user: "U2" },
            ],
            response_metadata: { next_cursor: "page2" },
          }
        : {
            ok: true,
            channels: [
              { id: "G1", name: "secret", is_private: true, is_member: true },
              { id: "M1", name: "mpdm-bob--carol-1", is_mpim: true },
            ],
            response_metadata: { next_cursor: "" },
          },
    );

    const chats = await adapter.listChats();

    expect(chats.map((c) => [c.id, c.title])).toEqual([
      ["C1", "#general"],
      ["D1", "Bob"],
      ["G1", "#secret"],
      ["M1", "mpdm-bob--carol-1"],
    ]);
    expect(mock.callsTo("conversations.list").map((c) => c.params)).toEqual([
      { types: "public_channel,private_channel,mpim,im", exclude_archived: "true", limit: "200" },
      {
        types: "public_channel,private_channel,mpim,im",
        exclude_archived: "true",
        limit: "200",
        cursor: "page2",
      },
    ]);
  });

  test("maps history oldest first with cached sender names", async () => {
    mock.handle("conversations.history", () => ({
      ok: true,
      messages: [
        { ts: "1700000003.000300", user: "U1", text: "on my way" },
        { ts: "1700000002.000200", subtype: "message_deleted" },
        { ts: "1700000001.000100", user: "U2", text: "where are you" },
        { ts: "1700000000.000000", user: "U2", text: "hi" },
      ],
    }));

    const messages = await adapter.fetchMessages(chatId("C1"), {
      limit: 20,
      before: messageId("1700000009.000000"),
    });

    expect(messages).toEqual([
      expect.objectContaining({ text: "hi", sender: "Bob", fromMe: false }),
      expect.objectContaining({ text: "where are you", sender: "Bob", fromMe: false }),
      {
        service: "slack",
        chatId: chatId("C1"),
        id: messageId("1700000003.000300"),
        sender: "나",
        fromMe: true,
        text: "on my way",
        sentAt: new Date(1_700_000_003_000),
      },
    ]);
    expect(mock.callsTo("conversations.history")[0]?.params).toEqual({
      channel: "C1",
      limit: "20",
      inclusive: "false",
      latest: "1700000009.000000",
    });
    const lookedUp = mock.callsTo("users.info").map((c) => c.params["user"] ?? "");
    expect(lookedUp.toSorted()).toEqual(["U1", "U2"]);
  });

  test("sends as the user through chat.postMessage", async () => {
    mock.handle("chat.postMessage", ({ channel, text }) => ({
      ok: true,
      channel,
      ts: "1700000100.000100",
      message: { user: "U1", text, ts: "1700000100.000100" },
    }));

    const sent = await adapter.send(chatId("C1"), "hello team");

    expect(sent).toEqual({
      service: "slack",
      chatId: chatId("C1"),
      id: messageId("1700000100.000100"),
      sender: "나",
      fromMe: true,
      text: "hello team",
      sentAt: new Date(1_700_000_100_000),
    });
    const [post] = mock.callsTo("chat.postMessage");
    expect(post).toMatchObject({
      method: "chat.postMessage",
      authorization: `Bearer ${USER_TOKEN}`,
      cookie: null,
      params: { channel: "C1", text: "hello team" },
    });
  });

  test("a rejected post is not_sent", async () => {
    mock.handle("chat.postMessage", () => ({ ok: false, error: "channel_not_found" }));
    expect(await rejection(adapter.send(chatId("C9"), "x"))).toMatchObject({ kind: "not_sent" });
  });

  test("a failed lookup before the post is not_sent and posts nothing", async () => {
    mock.handle("auth.test", () => new Response("down", { status: 503 }));
    expect(await rejection(adapter.send(chatId("C1"), "x"))).toMatchObject({ kind: "not_sent" });
    expect(mock.callsTo("chat.postMessage")).toHaveLength(0);
  });

  test("searches with search.messages and maps each match to its channel", async () => {
    mock.handle("search.messages", () => ({
      ok: true,
      messages: {
        matches: [
          { ts: "1700000200.000000", user: "U3", text: "deploy friday", channel: { id: "C1" } },
          { ts: "1700000150.000000", user: "U1", text: "deploy plan", channel: { id: "D1" } },
        ],
      },
    }));

    const hits = await adapter.search?.("deploy");

    expect(hits?.map((m) => [m.chatId, m.sender, m.text, m.fromMe])).toEqual([
      ["C1", "Carol", "deploy friday", false],
      ["D1", "나", "deploy plan", true],
    ]);
    expect(mock.callsTo("search.messages")[0]?.params).toMatchObject({
      query: "deploy",
      sort: "timestamp",
    });
  });
});
