import { afterEach, describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, messageId } from "../../core/types.ts";
import { createDiscordAdapter, createDiscordService } from "./adapter.ts";
import { parseDiscordAuth } from "./credentials.ts";
import { GUILD, KIM, context, discordMessage } from "./fixtures.test-support.ts";
import { ME, json, startMockDiscord, type MockDiscord, type Route } from "./mock.test-support.ts";
import { routeKey } from "./rest.ts";

const LEE = { id: "201", username: "lee", global_name: null };
const PARK = { id: "202", username: "park" };

const BASE_ROUTES: Record<string, Route> = {
  "GET /users/@me": (req) =>
    req.authorization === "bad"
      ? json({ message: "401: Unauthorized" }, { status: 401 })
      : json(ME),
  "GET /users/@me/guilds": () => json([GUILD]),
  "GET /guilds/1/channels": () =>
    json([
      { id: "11", type: 0, name: "잡담", position: 2 },
      { id: "12", type: 2, name: "음성", position: 0 },
      { id: "13", type: 5, name: "공지", position: 1 },
      { id: "14", type: 4, name: "카테고리", position: 3 },
    ]),
  "GET /users/@me/channels": () =>
    json([
      { id: "21", type: 1, recipients: [KIM], last_message_id: "5" },
      { id: "22", type: 3, name: null, recipients: [LEE, PARK], last_message_id: "9" },
      { id: "23", type: 3, name: "스터디", recipients: [], last_message_id: "1" },
    ]),
  "GET /channels/11/messages": () =>
    json([discordMessage("3", "11", ME, "c"), discordMessage("2", "11", KIM, "b")]),
  "POST /channels/11/messages": (req) =>
    json(discordMessage("9", "11", ME, String(Reflect.get(Object(req.body), "content")))),
  "POST /channels/40/messages": () => json({ message: "Cannot send" }, { status: 400 }),
  "POST /channels/41/messages": () => json({ message: "oops" }, { status: 503 }),
  "GET /guilds/1/messages/search": () =>
    json({
      total_results: 2,
      messages: [
        [discordMessage("4", "11", KIM, "회식 old")],
        [discordMessage("8", "13", ME, "회식 new")],
      ],
    }),
};

let mock: MockDiscord | undefined;

function serve(extra: Record<string, Route> = {}) {
  const started = startMockDiscord({ ...BASE_ROUTES, ...extra });
  mock = started;
  return started;
}

function adapterFor(server: MockDiscord, tokenType: "bot" | "user", sleeps: number[] = []) {
  return createDiscordAdapter({ token: "tok", tokenType }, server.endpoints(sleeps));
}

afterEach(async () => {
  await mock?.stop();
  mock = undefined;
});

describe("discord chats", () => {
  test("bot mode lists only server text channels, titled 서버 #채널", async () => {
    const server = serve();
    const chats = await adapterFor(server, "bot").listChats();
    expect(chats.map((c) => [c.id, c.title])).toEqual([
      ["13", "서버 #공지"],
      ["11", "서버 #잡담"],
    ]);
    expect(server.requests.map((r) => r.path)).not.toContain("/users/@me/channels");
    expect(server.requests.every((r) => r.authorization === "Bot tok")).toBe(true);
  });

  test("user mode lists DMs and group DMs newest first, then server channels", async () => {
    const server = serve();
    const titles = (await adapterFor(server, "user").listChats()).map((c) => c.title);
    expect(titles).toEqual(["lee, park", "김", "스터디", "서버 #공지", "서버 #잡담"]);
    expect(server.requests.every((r) => r.authorization === "tok")).toBe(true);
  });
});

describe("discord messages", () => {
  test("fetchMessages passes limit and before and returns oldest first", async () => {
    const server = serve();
    const page = await adapterFor(server, "user").fetchMessages(chatId("11"), {
      limit: 2,
      before: messageId("4"),
    });
    expect(page.map((m) => [m.id, m.text, m.sender, m.fromMe])).toEqual([
      ["2", "b", "김", false],
      ["3", "c", "Me", true],
    ]);
    const request = server.requests.find((r) => r.path === "/channels/11/messages");
    expect(request?.query.get("limit")).toBe("2");
    expect(request?.query.get("before")).toBe("4");
  });

  test("send posts the content and returns my message", async () => {
    const server = serve();
    const sent = await adapterFor(server, "bot").send(chatId("11"), "안녕");
    expect(sent).toMatchObject({ chatId: "11", text: "안녕", fromMe: true });
    const post = server.requests.find((r) => r.method === "POST");
    expect(post?.body).toEqual({ content: "안녕" });
  });

  test("send failures say whether the message went out", async () => {
    const adapter = adapterFor(serve(), "bot");
    expect(await rejection(adapter.send(chatId("40"), "x"))).toMatchObject({ kind: "not_sent" });
    expect(await rejection(adapter.send(chatId("41"), "x"))).toMatchObject({ kind: "uncertain" });
  });
});

describe("discord rate limits", () => {
  test("a 429 waits retry_after and retries", async () => {
    let calls = 0;
    const server = serve({
      "GET /channels/30/messages": () => {
        calls += 1;
        return calls === 1 ? json({ retry_after: 0.25, global: false }, { status: 429 }) : json([]);
      },
    });
    const sleeps: number[] = [];
    expect(
      await adapterFor(server, "bot", sleeps).fetchMessages(chatId("30"), { limit: 5 }),
    ).toEqual([]);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([250]);
  });

  test("an exhausted bucket delays the next call on that route only", async () => {
    const exhausted = () =>
      json([], { headers: { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset-After": "5" } });
    const server = serve({
      "GET /channels/31/messages": exhausted,
      "GET /channels/32/messages": () => json([]),
    });
    const sleeps: number[] = [];
    const adapter = adapterFor(server, "bot", sleeps);
    await adapter.fetchMessages(chatId("31"), { limit: 1 });
    await adapter.fetchMessages(chatId("32"), { limit: 1 });
    expect(sleeps).toEqual([]);
    await adapter.fetchMessages(chatId("31"), { limit: 1 });
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(4000);
    expect(sleeps[0]).toBeLessThanOrEqual(5000);
  });

  test("a global 429 delays calls on every other route too", async () => {
    let calls = 0;
    const server = serve({
      "GET /channels/34/messages": () => {
        calls += 1;
        return calls === 1 ? json({ retry_after: 5, global: true }, { status: 429 }) : json([]);
      },
      "GET /channels/35/messages": () => json([]),
    });
    const sleeps: number[] = [];
    const adapter = adapterFor(server, "bot", sleeps);
    await adapter.fetchMessages(chatId("34"), { limit: 1 });
    expect(sleeps[0]).toBe(5000);
    sleeps.length = 0;
    await adapter.fetchMessages(chatId("35"), { limit: 1 });
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThan(4000);
    expect(sleeps[0]).toBeLessThanOrEqual(5000);
  });

  test("repeated 429s end in a rate_limited error", async () => {
    const server = serve({
      "GET /channels/33/messages": () => json({ retry_after: 0 }, { status: 429 }),
    });
    const error = await rejection(
      adapterFor(server, "bot").fetchMessages(chatId("33"), { limit: 1 }),
    );
    expect(error).toMatchObject({ kind: "rate_limited" });
  });

  test("route keys keep the major parameter and fold other ids", () => {
    expect(routeKey("GET", "/channels/1/messages/2")).toBe("GET /channels/1/messages/:id");
    expect(routeKey("GET", "/guilds/7/channels")).toBe("GET /guilds/7/channels");
  });
});

describe("discord search", () => {
  test("user mode searches every server, newest first", async () => {
    const server = serve();
    const hits = (await adapterFor(server, "user").search?.("회식")) ?? [];
    expect(hits.map((m) => [m.text, m.fromMe])).toEqual([
      ["회식 new", true],
      ["회식 old", false],
    ]);
    expect(server.requests.find((r) => r.path.endsWith("/search"))?.query.get("content")).toBe(
      "회식",
    );
  });

  test("bot mode reports search as unsupported", async () => {
    const error = await rejection(adapterFor(serve(), "bot").search?.("x") ?? Promise.resolve());
    expect(error).toMatchObject({ kind: "unsupported" });
  });
});

describe("discord service definition", () => {
  test("verify calls /users/@me and rejects a bad token as auth", async () => {
    const server = serve();
    const service = createDiscordService(server.endpoints());
    expect(await service.verify(context("tok", "bot"))).toEqual({ account: "me (bot)" });
    expect(await service.verify(context("tok", "user"))).toEqual({ account: "me" });
    expect(await rejection(service.verify(context("bad", "user")))).toMatchObject({ kind: "auth" });
  });

  test("only a user token needs the risk notice", () => {
    const service = createDiscordService(serve().endpoints());
    expect(service.notice?.({ token: "t", tokenType: "user" })).toContain("Terms of Service");
    expect(service.notice?.({ token: "t", tokenType: "bot" })).toBeUndefined();
  });

  test("an unknown token type or empty token is an auth error", () => {
    expect(() => parseDiscordAuth({ token: "t", tokenType: "admin" })).toThrow(AdapterError);
    expect(() => parseDiscordAuth({ token: " ", tokenType: "bot" })).toThrow("empty");
  });
});
