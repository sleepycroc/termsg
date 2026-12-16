import { afterEach, describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { listen } from "./fixtures.test-support.ts";
import { connect, deliverMessage, disconnect, firstFrame, op } from "./gateway.test-support.ts";
import { BOT_INTENTS, OP } from "./gateway.ts";

afterEach(disconnect);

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

  test.each([
    [4004, "auth", "token"],
    [4014, "permission", "Message Content"],
  ])("close code %d surfaces a %s error mentioning %s", async (code, kind, hint) => {
    const { server, adapter: discord } = connect("bot");
    server.gateway.identifyCloseCode = code;
    const [event] = await listen(discord).next(1);
    if (event?.type !== "error") throw new Error("expected an error event");
    expect(event.error).toBeInstanceOf(AdapterError);
    expect(event.error).toMatchObject({ kind });
    expect(event.error.message).toContain(hint);
  });
});
