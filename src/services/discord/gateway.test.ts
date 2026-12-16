import { afterEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { createDiscordAdapter } from "./adapter.ts";
import { KIM, discordMessage, listen } from "./fixtures.test-support.ts";
import { BOT_INTENTS, OP } from "./gateway.ts";
import {
  ME,
  json,
  startMockDiscord,
  type MockDiscord,
  type ReceivedFrame,
} from "./mock.test-support.ts";

let mock: MockDiscord | undefined;
let adapter: Adapter | undefined;

function connect(tokenType: "bot" | "user") {
  const server = startMockDiscord({ "GET /users/@me": () => json(ME) });
  mock = server;
  const created = createDiscordAdapter({ token: "tok", tokenType }, server.endpoints());
  adapter = created;
  return { server, adapter: created };
}

const op = (code: number) => (frame: ReceivedFrame) => frame.op === code;

async function firstFrame(server: MockDiscord, what: string, code: number): Promise<ReceivedFrame> {
  const [frame] = await server.frames(what, op(code));
  if (frame === undefined) throw new Error(`no ${what}`);
  return frame;
}

async function deliverMessage(
  server: MockDiscord,
  events: ReturnType<typeof listen>,
  count: number,
) {
  server.dispatch("MESSAGE_CREATE", discordMessage(String(count), "11", KIM, `hi ${count}`));
  return events.next(count);
}

afterEach(async () => {
  await adapter?.close();
  await mock?.stop();
  adapter = undefined;
  mock = undefined;
});

describe("discord gateway", () => {
  test("bot IDENTIFY sends the token with the four intents", async () => {
    const { server, adapter: discord } = connect("bot");
    listen(discord);
    const identify = await firstFrame(server, "IDENTIFY", OP.identify);
    expect(BOT_INTENTS).toBe(1 + 512 + 4096 + 32768);
    expect(identify).toMatchObject({ path: "/gateway", d: { token: "tok", intents: BOT_INTENTS } });
    expect(server.requests.map((r) => r.path)).toContain("/gateway");
  });

  test("user IDENTIFY sends the bare token without intents", async () => {
    const { server, adapter: discord } = connect("user");
    listen(discord);
    const identify = await firstFrame(server, "IDENTIFY", OP.identify);
    expect(identify.d).toMatchObject({ token: "tok" });
    expect(identify.d).not.toHaveProperty("intents");
  });

  test("MESSAGE_CREATE reaches subscribers as a message", async () => {
    const { server, adapter: discord } = connect("bot");
    const events = listen(discord);
    await firstFrame(server, "IDENTIFY", OP.identify);
    const [event] = await deliverMessage(server, events, 1);
    expect(event).toMatchObject({
      type: "message",
      message: { service: "discord", chatId: "11", text: "hi 1", sender: "김", fromMe: false },
    });
  });

  test("heartbeats carry the last sequence and stay on one connection while acked", async () => {
    const { server, adapter: discord } = connect("bot");
    server.gateway.heartbeatInterval = 20;
    const events = listen(discord);
    await firstFrame(server, "IDENTIFY", OP.identify);
    await deliverMessage(server, events, 1);
    await server.frames("heartbeats with seq 2", (f) => f.op === OP.heartbeat && f.d === 2, 3);
    expect(server.connections).toEqual(["/gateway"]);
  });

  test("a server heartbeat request is answered at once", async () => {
    const { server, adapter: discord } = connect("bot");
    listen(discord);
    await firstFrame(server, "IDENTIFY", OP.identify);
    await server.frames("first heartbeat", op(OP.heartbeat));
    server.send({ op: OP.heartbeat });
    await server.frames("requested heartbeat", op(OP.heartbeat), 2);
  });

  test("a missing ACK is treated as a zombie and the session is resumed", async () => {
    const { server, adapter: discord } = connect("bot");
    server.gateway.heartbeatInterval = 20;
    const events = listen(discord);
    await firstFrame(server, "IDENTIFY", OP.identify);
    await deliverMessage(server, events, 1);
    server.gateway.ackHeartbeats = false;
    const resume = await firstFrame(server, "RESUME", OP.resume);
    expect(resume).toMatchObject({
      path: "/resume",
      d: { token: "tok", session_id: "session-1", seq: 2 },
    });
  });

  test("RESUME follows a server-side close and events keep flowing", async () => {
    const { server, adapter: discord } = connect("user");
    const events = listen(discord);
    await firstFrame(server, "IDENTIFY", OP.identify);
    await deliverMessage(server, events, 1);
    server.closeSockets(4000);
    const resume = await firstFrame(server, "RESUME", OP.resume);
    expect(resume).toMatchObject({ path: "/resume", d: { session_id: "session-1", seq: 2 } });
    const delivered = await deliverMessage(server, events, 2);
    expect(delivered.at(-1)).toMatchObject({ type: "message", message: { text: "hi 2" } });
    expect((await server.frames("identify", op(OP.identify))).length).toBe(1);
    expect(server.connections).toEqual(["/gateway", "/resume"]);
  });

  test("close code 4014 surfaces a permission error about the Message Content intent", async () => {
    const { server, adapter: discord } = connect("bot");
    server.gateway.identifyCloseCode = 4014;
    const [event] = await listen(discord).next(1);
    if (event?.type !== "error") throw new Error("expected an error event");
    expect(event.error).toBeInstanceOf(AdapterError);
    expect(event.error).toMatchObject({ kind: "permission" });
    expect(event.error.message).toContain("Message Content");
  });
});
