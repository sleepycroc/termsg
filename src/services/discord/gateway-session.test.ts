import { afterEach, describe, expect, test } from "bun:test";
import { listen } from "./fixtures.test-support.ts";
import { connect, deliverMessage, disconnect, firstFrame, op } from "./gateway.test-support.ts";
import { OP } from "./gateway.ts";

// The mock's jitter is 0, so an INVALID_SESSION wait is exactly the 1 s floor.
const INVALID_SESSION_WAIT_MS = 1000;

afterEach(disconnect);

async function ready(tokenType: "bot" | "user") {
  const connection = connect(tokenType);
  const events = listen(connection.adapter);
  await firstFrame(connection.server, "IDENTIFY", OP.identify);
  await deliverMessage(connection.server, events, 1);
  return { ...connection, events };
}

describe("discord gateway session", () => {
  test("RECONNECT resumes the session on the resume URL without a second IDENTIFY", async () => {
    const { server } = await ready("bot");
    server.send({ op: OP.reconnect, d: null });
    const resume = await firstFrame(server, "RESUME", OP.resume);
    expect(resume).toMatchObject({
      path: "/resume",
      d: { token: "tok", session_id: "session-1", seq: 2 },
    });
    expect(server.connections).toEqual(["/gateway", "/resume"]);
    expect(await server.frames("identify", op(OP.identify))).toHaveLength(1);
  });

  test("INVALID_SESSION d:false identifies again on the /gateway URL", async () => {
    const { server } = await ready("bot");
    server.send({ op: OP.invalidSession, d: false });
    const identifies = await server.frames("second IDENTIFY", op(OP.identify), 2);
    expect(identifies.map((frame) => frame.path)).toEqual(["/gateway", "/gateway"]);
    expect(server.connections).toEqual(["/gateway", "/gateway"]);
  });

  test("INVALID_SESSION d:true waits at least a second, then resumes", async () => {
    const { server } = await ready("bot");
    const sentAt = Date.now();
    server.send({ op: OP.invalidSession, d: true });
    const resume = await firstFrame(server, "RESUME", OP.resume);
    expect(Date.now() - sentAt).toBeGreaterThanOrEqual(INVALID_SESSION_WAIT_MS - 50);
    expect(resume).toMatchObject({ path: "/resume", d: { session_id: "session-1", seq: 2 } });
  });

  test("close() while a reconnect is pending opens no new socket", async () => {
    const { server, adapter } = await ready("bot");
    server.send({ op: OP.invalidSession, d: true });
    await server.openSockets(0);
    await adapter.close();
    // Absence can only be observed by outliving the pending reconnect timer.
    await Bun.sleep(INVALID_SESSION_WAIT_MS + 500);
    expect(server.connections).toEqual(["/gateway"]);
  });

  test("a fatal close lets a later subscribe connect again", async () => {
    const { server, adapter } = connect("bot");
    server.gateway.identifyCloseCode = 4004;
    const [event] = await listen(adapter).next(1);
    expect(event).toMatchObject({ type: "error", error: { kind: "auth" } });
    server.gateway.identifyCloseCode = 0;
    listen(adapter);
    await server.connectionCount(2);
    expect(await server.frames("second IDENTIFY", op(OP.identify), 2)).toHaveLength(2);
  });
});
