import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import {
  messageDelta,
  operation,
  type GatewayMode,
  type PushedMessage,
} from "./realtime/fake-gateway.test-support.ts";
import {
  INBOX,
  PAGE,
  startHarness,
  textOf,
  type Harness,
} from "./realtime/harness.test-support.ts";
import { RELOGIN_NOTICE } from "./realtime/supervisor.ts";

const INBOX_MS = 30_000;
const RETRY_MS = 5 * 60_000;

let h: Harness;

beforeEach(async () => {
  h = await startHarness();
});

afterEach(async () => {
  await h.stop();
});

const pushDelta = (message: PushedMessage): void =>
  h.gateway.respond([operation.delta(messageDelta(message))]);

const release = async (ms: number): Promise<void> => (await h.mock.waits.take(ms))();

describe("instagram realtime fallback", () => {
  test("a dropped socket reconnects after 1 s without polling", async () => {
    await h.openLive();

    h.gateway.drop();
    await release(1_000);

    await h.gateway.reached("sync", 2);
    expect(h.mock.waits.isPending(INBOX_MS)).toBe(false);
  });

  test("three failures in a row start polling; the 5-minute retry goes live and stops it", async () => {
    h.gateway.mode = "refuse";
    await h.adapter.listChats();
    h.subscribe();
    await h.gateway.reached("refused", 1);
    await release(1_000);
    await h.gateway.reached("refused", 2);
    await release(2_000);
    await h.gateway.reached("refused", 3);

    await h.mock.waits.requested(INBOX_MS);
    await h.mock.waits.requested(RETRY_MS);
    h.gateway.mode = "accept";
    await release(RETRY_MS);
    await h.gateway.reached("sync", 1);
    const arrived = h.next();
    pushDelta({
      threadKey: "17840001",
      messageId: "mid.4",
      senderId: "9222",
      ms: 4_000,
      text: "live",
    });
    expect(textOf(await arrived)).toBe("live");

    expect(h.mock.waits.isPending(INBOX_MS)).toBe(false);
    expect(h.gateway.count("upgrade")).toBe(4);
  });

  test("polling after a drop does not repeat a message the socket already delivered", async () => {
    await h.openLive();
    const arrived = h.next();
    pushDelta({
      threadKey: "17840001",
      messageId: "mid.5",
      senderId: "9222",
      ms: 5_000,
      text: "once",
    });
    await arrived;
    h.mock.handle("GET", INBOX, () => ({
      status: "ok",
      viewer: { pk: 111, username: "owner.ig" },
      inbox: {
        threads: [
          {
            thread_id: "T1",
            thread_v2_id: "17840001",
            users: [{ pk: 222, username: "bob" }],
            items: [
              {
                item_id: "rest-5",
                user_id: 222,
                timestamp: "5000000",
                item_type: "text",
                text: "once",
              },
              {
                item_id: "rest-6",
                user_id: 222,
                timestamp: "6000000",
                item_type: "text",
                text: "later",
              },
            ],
          },
        ],
        has_older: false,
      },
    }));

    h.gateway.mode = "refuse";
    h.gateway.drop();
    await release(1_000);
    await release(2_000);
    await h.mock.waits.tick(INBOX_MS);

    expect(h.events.map(textOf)).toEqual(["once", "later"]);
  });

  test("a message polled over REST first is not shown again when the socket delivers it", async () => {
    h.gateway.mode = "refuse";
    await h.adapter.listChats();
    h.subscribe();
    await h.gateway.reached("refused", 1);
    await release(1_000);
    await release(2_000);
    await h.gateway.reached("refused", 3);
    h.mock.handle("GET", INBOX, () => ({
      status: "ok",
      viewer: { pk: 111, username: "owner.ig" },
      inbox: {
        threads: [
          {
            thread_id: "T1",
            thread_v2_id: "17840001",
            users: [{ pk: 222, username: "bob", interop_messaging_user_fbid: 9222 }],
            items: [
              {
                item_id: "rest-7",
                user_id: 222,
                timestamp: "7000000",
                item_type: "text",
                text: "polled",
              },
            ],
          },
        ],
        has_older: false,
      },
    }));
    const polled = h.next();
    await h.mock.waits.tick(INBOX_MS);
    expect(textOf(await polled)).toBe("polled");

    h.gateway.mode = "accept";
    await release(RETRY_MS);
    await h.gateway.reached("sync", 1);
    const after = h.next();
    pushDelta({
      threadKey: "17840001",
      messageId: "mid.7",
      senderId: "9222",
      ms: 7_000,
      text: "polled",
    });
    pushDelta({
      threadKey: "17840001",
      messageId: "mid.8",
      senderId: "9222",
      ms: 8_000,
      text: "socket only",
    });
    await after;

    expect(h.events.map(textOf)).toEqual(["polled", "socket only"]);
  });

  test.each<[string, GatewayMode | "deauth-frame"]>([
    ["a deauth frame", "deauth-frame"],
    ["close code 4003", "close-4003"],
  ])("%s shows the relogin notice and stops retrying", async (_, how) => {
    if (how === "deauth-frame") {
      await h.openLive();
    } else {
      h.gateway.mode = how;
      await h.adapter.listChats();
    }
    const reported = h.next();
    if (how === "deauth-frame") h.gateway.send({ kind: "deauth" });
    else h.subscribe();

    const event = await reported;

    expect(event.type === "error" ? event.error : undefined).toEqual(
      new AdapterError("auth", RELOGIN_NOTICE),
    );
    expect(h.mock.waits.isPending(1_000)).toBe(false);
    expect(h.mock.waits.isPending(INBOX_MS)).toBe(false);
    expect(h.gateway.count("upgrade")).toBe(1);
  });

  test("HTTP 401 on the upgrade retries once and shows the notice when the inbox page sends to the login", async () => {
    h.gateway.mode = "unauthorized";
    await h.adapter.listChats();
    const reported = h.next();
    h.subscribe();
    await h.gateway.reached("refused", 1);
    h.mock.handle(
      "GET",
      PAGE,
      () => new Response(null, { status: 302, headers: { location: "/accounts/login/" } }),
    );

    await release(1_000);

    expect(textOf(await reported)).toBe(`error: ${RELOGIN_NOTICE}`);
    expect(h.gateway.count("upgrade")).toBe(1);
    expect(h.mock.waits.isPending(2_000)).toBe(false);
  });

  test("an inbox page that redirects to the login shows the relogin notice without connecting", async () => {
    h.mock.handle(
      "GET",
      PAGE,
      () =>
        new Response(null, {
          status: 302,
          headers: { location: "/accounts/login/?next=/direct/inbox/" },
        }),
    );
    const reported = h.next();
    h.subscribe();

    expect(textOf(await reported)).toBe(`error: ${RELOGIN_NOTICE}`);
    expect(h.gateway.count("upgrade")).toBe(0);
  });
});
