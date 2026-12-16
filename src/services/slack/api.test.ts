import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { slackApi } from "./api.ts";
import { startSlackMock, type SlackMock } from "./mock.test-support.ts";

let mock: SlackMock;

beforeEach(() => {
  mock = startSlackMock();
});

afterEach(async () => {
  await mock.stop();
});

describe("slack web api client", () => {
  test("posts form params with the bearer token", async () => {
    mock.handle("auth.test", () => ({ ok: true, user_id: "U1" }));
    const body = await slackApi("xoxp-1", mock.options())("auth.test", { limit: 5, flag: true });
    expect(body["user_id"]).toBe("U1");
    expect(mock.calls).toEqual([
      { method: "auth.test", authorization: "Bearer xoxp-1", params: { limit: "5", flag: "true" } },
    ]);
  });

  test("retries a 429 after its Retry-After delay", async () => {
    let attempts = 0;
    mock.handle("conversations.list", () => {
      attempts += 1;
      return attempts === 1
        ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } })
        : { ok: true, channels: [] };
    });
    const body = await slackApi("xoxp-1", mock.options())("conversations.list");
    expect(body["channels"]).toEqual([]);
    expect(mock.sleeps).toEqual([2000]);
    expect(mock.callsTo("conversations.list")).toHaveLength(2);
  });

  test("gives up as rate_limited when 429 persists", async () => {
    mock.handle("search.messages", () => new Response("", { status: 429 }));
    const error = await rejection(slackApi("xoxp-1", mock.options())("search.messages"));
    expect(error).toMatchObject({ kind: "rate_limited" });
    expect(mock.sleeps).toEqual([1000, 1000, 1000]);
  });

  test.each([
    ["invalid_auth", "auth"],
    ["missing_scope", "permission"],
    ["ratelimited", "rate_limited"],
    ["channel_not_found", "unavailable"],
  ] as const)("maps the %s error to %s", async (code, kind) => {
    mock.handle("auth.test", () => ({ ok: false, error: code }));
    const error = await rejection(slackApi("xoxp-1", mock.options())("auth.test"));
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ kind });
  });

  test("reports an unreachable server as a network error", async () => {
    const options = mock.options();
    await mock.stop();
    const error = await rejection(slackApi("xoxp-1", options)("auth.test"));
    expect(error).toMatchObject({ kind: "network" });
  });
});
