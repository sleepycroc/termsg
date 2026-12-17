import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../../core/adapter.ts";
import { chatId } from "../../core/types.ts";
import { createSlackAdapter } from "./adapter.ts";
import { RELOGIN_TEXT } from "./api.ts";
import { context, events, startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { D_COOKIE, LOGIN_UA } from "./session.test-support.ts";

const SESSION = { sessionToken: "xoxc-1-2-3-abc", sessionCookie: D_COOKIE, userAgent: LOGIN_UA };

let mock: SlackMock;
let adapter: Adapter | undefined;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1" }));
  mock.handle("users.info", () => ({ ok: true, user: { profile: { display_name: "Bob" } } }));
  mock.handle("rtm.connect", () => ({ ok: true, url: mock.socketUrl }));
});

afterEach(async () => {
  await adapter?.close();
  adapter = undefined;
  await mock.stop();
});

const message = (text: string, ts: string) =>
  JSON.stringify({ type: "message", channel: "C1", user: "U2", text, ts });

function sessionAdapter() {
  const slack = createSlackAdapter(context(SESSION), mock.options());
  adapter = slack;
  return { slack, received: events() };
}

describe("slack RTM with a session token", () => {
  test("connects with the session's cookie and UA and delivers messages in real time", async () => {
    const { slack, received } = sessionAdapter();
    slack.subscribe(received.listener);
    const socket = await mock.connections.next();

    socket.send(JSON.stringify({ type: "hello" }));
    socket.send(message("live", "1700000600.000100"));

    expect(await received.next()).toMatchObject({
      type: "message",
      message: { chatId: chatId("C1"), sender: "Bob", text: "live" },
    });
    const connect = mock.callsTo("rtm.connect")[0];
    expect(connect).toMatchObject({
      authorization: `Bearer ${SESSION.sessionToken}`,
      cookie: `d=${D_COOKIE}`,
      userAgent: LOGIN_UA,
    });
    const upgrade = mock.upgrades[0];
    expect([upgrade?.get("cookie"), upgrade?.get("user-agent"), upgrade?.get("origin")]).toEqual([
      `d=${D_COOKIE}`,
      LOGIN_UA,
      "https://app.slack.com",
    ]);
    expect(mock.calls.every((call) => call.userAgent === LOGIN_UA)).toBe(true);
  });

  test("goodbye reconnects, and the next hello fetches what the open chat missed", async () => {
    mock.handle("conversations.history", ({ oldest }) => ({
      ok: true,
      messages:
        oldest === undefined ? [] : [{ ts: "1700000700.000000", user: "U2", text: "missed" }],
    }));
    const { slack, received } = sessionAdapter();
    await slack.fetchMessages(chatId("C1"), { limit: 30 });
    slack.subscribe(received.listener);
    const first = await mock.connections.next();
    first.send(JSON.stringify({ type: "hello" }));
    first.send(message("before", "1700000600.000100"));
    await received.next();

    first.send(JSON.stringify({ type: "goodbye" }));
    const second = await mock.connections.next();
    second.send(JSON.stringify({ type: "hello" }));

    expect(await received.next()).toMatchObject({ message: { text: "missed" } });
    expect(mock.callsTo("rtm.connect")).toHaveLength(2);
    expect(mock.callsTo("conversations.history").at(-1)?.params).toMatchObject({
      channel: "C1",
      oldest: "1700000600.000100",
    });
  });

  test("pings on each tick and reconnects when a ping goes unanswered", async () => {
    const { slack, received } = sessionAdapter();
    slack.subscribe(received.listener);
    const first = await mock.connections.next();
    first.send(message("open", "1700000600.000100"));
    await received.next();

    await mock.ping();
    expect(await mock.frames.next()).toEqual({ id: 1, type: "ping" });
    first.send(JSON.stringify({ type: "pong", reply_to: 1 }));
    first.send(message("answered", "1700000601.000100"));
    await received.next();
    await mock.ping();
    expect(await mock.frames.next()).toEqual({ id: 2, type: "ping" });
    await mock.ping();

    await mock.connections.next();
    expect(mock.callsTo("rtm.connect")).toHaveLength(2);
  });

  test("a refused session asks the owner to log in again", async () => {
    mock.handle("rtm.connect", () => ({ ok: false, error: "invalid_auth" }));
    const { slack, received } = sessionAdapter();
    slack.subscribe(received.listener);

    expect(await received.next()).toMatchObject({
      type: "error",
      error: { kind: "auth", message: RELOGIN_TEXT },
    });
  });

  test("polling takes over when Slack does not allow RTM for the token", async () => {
    mock.handle("rtm.connect", () => ({ ok: false, error: "not_allowed_token_type" }));
    mock.handle("conversations.history", () => ({
      ok: true,
      messages:
        mock.callsTo("conversations.history").length === 1
          ? []
          : [{ ts: "1700000800.000000", user: "U2", text: "polled" }],
    }));
    const polling = Promise.withResolvers<() => Promise<void>>();
    adapter = createSlackAdapter(context(SESSION), {
      ...mock.options(),
      pollTicker: (tick) => {
        polling.resolve(tick);
        return () => {};
      },
    });
    const received = events();
    await adapter.fetchMessages(chatId("C1"), { limit: 30 });
    adapter.subscribe(received.listener);

    await (
      await polling.promise
    )();

    expect(await received.next()).toMatchObject({ message: { text: "polled" } });
  });
});
