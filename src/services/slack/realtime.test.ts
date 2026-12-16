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
    adapter = createSlackAdapter(context({ userToken: "xoxp-owner" }), mock.options(5));
    await adapter.fetchMessages(chatId("D1"), { limit: 30 });
    const received = events();

    adapter.subscribe(received.listener);

    expect(await received.next()).toMatchObject({ message: { text: "first", fromMe: true } });
    expect(await received.next()).toMatchObject({ message: { text: "second", sender: "Bob" } });
    expect(mock.callsTo("conversations.history")[1]?.params).toMatchObject({
      channel: "D1",
      oldest: "1700000400.000000",
    });
    expect(mock.callsTo("apps.connections.open")).toHaveLength(0);
  });
});
