import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../../core/adapter.ts";
import { chatId } from "../../core/types.ts";
import { createSlackAdapter } from "./adapter.ts";
import { context, events, startSlackMock, type SlackMock } from "./mock.test-support.ts";

let mock: SlackMock;
let adapter: Adapter | undefined;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1" }));
  mock.handle("users.info", () => ({ ok: true, user: { profile: { display_name: "Bob" } } }));
});

afterEach(async () => {
  await adapter?.close();
  adapter = undefined;
  await mock.stop();
});

function messageEnvelope(envelopeId: string, text: string): string {
  return JSON.stringify({
    envelope_id: envelopeId,
    type: "events_api",
    accepts_response_payload: false,
    payload: {
      type: "event_callback",
      event: { type: "message", channel: "C1", user: "U2", text, ts: "1700000300.000100" },
    },
  });
}

describe("slack realtime", () => {
  test("Socket Mode delivers message events and acks every envelope", async () => {
    mock.handle("apps.connections.open", () => ({ ok: true, url: mock.socketUrl }));
    adapter = createSlackAdapter(
      context({ userToken: "xoxp-owner", appToken: "xapp-app" }),
      mock.options(),
    );
    const received = events();
    adapter.subscribe(received.listener);
    const socket = await mock.connections.next();

    socket.send(JSON.stringify({ type: "hello", num_connections: 1 }));
    socket.send(messageEnvelope("env-1", "ping"));

    expect(await mock.acks.next()).toBe("env-1");
    expect(await received.next()).toEqual({
      type: "message",
      message: expect.objectContaining({
        service: "slack",
        chatId: chatId("C1"),
        sender: "Bob",
        fromMe: false,
        text: "ping",
      }),
    });
    expect(mock.callsTo("apps.connections.open")[0]?.authorization).toBe("Bearer xapp-app");
  });

  test("Socket Mode reconnects on a disconnect envelope", async () => {
    mock.handle("apps.connections.open", () => ({ ok: true, url: mock.socketUrl }));
    adapter = createSlackAdapter(
      context({ userToken: "xoxp-owner", appToken: "xapp-app" }),
      mock.options(),
    );
    const received = events();
    adapter.subscribe(received.listener);
    const first = await mock.connections.next();

    first.send(JSON.stringify({ type: "disconnect", reason: "refresh_requested" }));
    const second = await mock.connections.next();
    second.send(messageEnvelope("env-2", "after refresh"));

    expect(await received.next()).toMatchObject({ message: { text: "after refresh" } });
    expect(await mock.acks.next()).toBe("env-2");
    expect(mock.callsTo("apps.connections.open")).toHaveLength(2);
  });

  test("Socket Mode backs off while sockets drop before hello and resets after hello", async () => {
    mock.handle("apps.connections.open", () => ({ ok: true, url: mock.socketUrl }));
    adapter = createSlackAdapter(
      context({ userToken: "xoxp-owner", appToken: "xapp-app" }),
      mock.options(),
    );
    adapter.subscribe(() => undefined);

    for (let drop = 0; drop < 3; drop += 1) (await mock.connections.next()).close();
    const greeted = await mock.connections.next();
    greeted.send(JSON.stringify({ type: "hello", num_connections: 1 }));
    greeted.close();
    await mock.connections.next();

    expect(mock.sleeps).toEqual([1000, 2000, 4000, 1000]);
  });

  test("without an app token the open chat is polled for new messages", async () => {
    mock.handle("conversations.history", ({ oldest }) => {
      if (oldest === undefined) {
        return { ok: true, messages: [{ ts: "1700000400.000000", user: "U2", text: "old" }] };
      }
      return {
        ok: true,
        messages: [
          { ts: "1700000402.000000", user: "U2", text: "second" },
          { ts: "1700000401.000000", user: "U1", text: "first" },
        ],
      };
    });
    adapter = createSlackAdapter(context({ userToken: "xoxp-owner" }), mock.options());
    await adapter.fetchMessages(chatId("D1"), { limit: 30 });
    const received = events();

    adapter.subscribe(received.listener);
    await mock.poll();

    expect(await received.next()).toMatchObject({ message: { text: "first", fromMe: true } });
    expect(await received.next()).toMatchObject({ message: { text: "second", sender: "Bob" } });
    expect(mock.callsTo("conversations.history")[1]?.params).toMatchObject({
      channel: "D1",
      oldest: "1700000400.000000",
    });
    expect(mock.callsTo("apps.connections.open")).toHaveLength(0);
  });

  test("a poll follows has_more so a burst larger than one page arrives whole", async () => {
    mock.handle("conversations.history", ({ oldest, cursor }) => {
      if (oldest === undefined) {
        return { ok: true, messages: [{ ts: "1700000500.000000", user: "U2", text: "old" }] };
      }
      if (cursor === undefined) {
        return {
          ok: true,
          messages: [
            { ts: "1700000503.000000", user: "U2", text: "third" },
            { ts: "1700000502.000000", user: "U2", text: "second" },
          ],
          has_more: true,
          response_metadata: { next_cursor: "page2" },
        };
      }
      return {
        ok: true,
        messages: [{ ts: "1700000501.000000", user: "U2", text: "first" }],
        has_more: false,
      };
    });
    adapter = createSlackAdapter(context({ userToken: "xoxp-owner" }), mock.options());
    await adapter.fetchMessages(chatId("D1"), { limit: 30 });
    const texts: string[] = [];
    adapter.subscribe((event) => {
      if (event.type === "message") texts.push(event.message.text);
    });

    await mock.poll();

    expect(texts).toEqual(["first", "second", "third"]);
    expect(mock.callsTo("conversations.history").at(-1)?.params).toMatchObject({
      channel: "D1",
      oldest: "1700000500.000000",
      cursor: "page2",
    });
  });

  test("polling stops once the owner leaves the chat and resumes on the next fetch", async () => {
    mock.handle("conversations.list", () => ({ ok: true, channels: [] }));
    mock.handle("conversations.history", () => ({ ok: true, messages: [] }));
    adapter = createSlackAdapter(context({ userToken: "xoxp-owner" }), mock.options());
    await adapter.fetchMessages(chatId("D1"), { limit: 30 });
    adapter.subscribe(() => undefined);

    await adapter.listChats();
    await mock.poll();
    expect(mock.callsTo("conversations.history")).toHaveLength(1);

    await adapter.fetchMessages(chatId("D1"), { limit: 30 });
    await mock.poll();
    expect(mock.callsTo("conversations.history")).toHaveLength(3);
  });
});
