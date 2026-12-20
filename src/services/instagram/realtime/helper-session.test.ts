import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperClient, type HelperClient } from "../chrome/client.ts";
import { realLibrary } from "../chrome/local-h2.test-support.ts";
import { netOver, REAL_CLOCK, spawnHelper } from "../chrome/net.ts";
import type { Wait } from "../poller.ts";
import { runSession, type SocketSetup } from "./connection.ts";
import type { LiveMessage } from "./deltas.ts";
import {
  messageDelta,
  operation,
  startFakeGateway,
  type FakeGateway,
} from "./fake-gateway.test-support.ts";

const library = await realLibrary();
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/159.0.0.0 Safari/537.36";
/** Resolves only when the session ends, so no heartbeat runs during the test. */
const idle: Wait = (_ms, signal) =>
  new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

const setupFor = (gateway: FakeGateway): SocketSetup => ({
  url: gateway.url,
  cookie: "sessionid=111%3Aabc; csrftoken=csrf-xyz",
  userAgent: UA,
  acceptLanguage: "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
  page: { appId: "936619743392459", viewerFbid: "9111", deviceId: "dev-1" },
  seqId: 400n,
  seqAtMs: 1_000,
  retries: 0,
});

describe.skipIf(library === undefined)("a realtime session through the real helper", () => {
  let dir: string;
  let client: HelperClient;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "termsg-ws-session-"));
    client = helperClient({
      spawn: () => spawnHelper(library ?? "", join(dir, "helper.log")),
      clock: REAL_CLOCK,
    });
  });
  afterAll(async () => {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  });

  test("subscribes, receives a delta and ends with deauth on close 4003", async () => {
    const gateway = startFakeGateway();
    const socket = netOver(client).client(UA).socket;
    const live = Promise.withResolvers<void>();
    const pushed = Promise.withResolvers<readonly LiveMessage[]>();
    const session = runSession(
      setupFor(gateway),
      { live: () => live.resolve(), delta: (delta) => pushed.resolve(delta.messages) },
      { wait: idle, socket },
      new AbortController().signal,
    );
    await live.promise;
    gateway.respond([
      operation.delta(
        messageDelta({
          threadKey: "17840001",
          messageId: "mid.1",
          senderId: "9222",
          ms: 5,
          text: "realtime hi",
        }),
      ),
    ]);
    const messages = await pushed.promise;
    expect(messages.map((message) => message.text)).toEqual(["realtime hi"]);
    expect(gateway.upgrades[0]?.headers.get("cookie")).toBe(
      "sessionid=111%3Aabc; csrftoken=csrf-xyz",
    );
    expect(gateway.upgrades[0]?.headers.get("sec-fetch-mode")).toBeNull();
    gateway.mode = "close-4003";
    gateway.drop();
    const dropped = await session;
    expect(dropped.kind).toBe("dropped");

    const refused = await runSession(
      setupFor(gateway),
      { live: () => undefined, delta: () => undefined },
      { wait: idle, socket },
      new AbortController().signal,
    );
    await gateway.stop();
    expect(refused).toMatchObject({ kind: "deauth", reason: "closed with 4003 unauthorized" });
  });

  test("an upgrade the gateway refuses ends as dropped with the status", async () => {
    const gateway = startFakeGateway();
    gateway.mode = "unauthorized";
    const end = await runSession(
      setupFor(gateway),
      { live: () => undefined, delta: () => undefined },
      { wait: idle, socket: netOver(client).client(UA).socket },
      new AbortController().signal,
    );
    await gateway.stop();

    expect(end).toEqual({ kind: "dropped", reason: "closed with 1006 upgrade HTTP 401" });
  });
});
