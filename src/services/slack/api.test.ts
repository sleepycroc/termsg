import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { RELOGIN_TEXT, slackApi } from "./api.ts";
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
    const body = await slackApi({ token: "xoxp-1" }, mock.options())("auth.test", {
      limit: 5,
      flag: true,
    });
    expect(body["user_id"]).toBe("U1");
    expect(mock.calls).toMatchObject([
      {
        method: "auth.test",
        authorization: "Bearer xoxp-1",
        cookie: null,
        params: { limit: "5", flag: "true" },
      },
    ]);
  });

  test("a session call sends the d cookie and the login's User-Agent", async () => {
    mock.handle("auth.test", () => ({ ok: true, user_id: "U1" }));
    const auth = { token: "xoxc-1", cookie: "xoxd-abc%2F", userAgent: "LoginUA/1" };
    await slackApi(auth, mock.options())("auth.test");
    expect(mock.calls).toMatchObject([
      {
        authorization: "Bearer xoxc-1",
        cookie: "d=xoxd-abc%2F",
        userAgent: "LoginUA/1",
      },
    ]);
  });

  test.each(["invalid_auth", "token_revoked", "not_authed"])(
    "%s asks the owner to log in again",
    async (code) => {
      mock.handle("auth.test", () => ({ ok: false, error: code }));
      const error = await rejection(slackApi({ token: "xoxc-1" }, mock.options())("auth.test"));
      expect(error).toMatchObject({ kind: "auth", message: RELOGIN_TEXT });
    },
  );

  test("retries a 429 after its Retry-After delay", async () => {
    let attempts = 0;
    mock.handle("conversations.list", () => {
      attempts += 1;
      return attempts === 1
        ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } })
        : { ok: true, channels: [] };
    });
    const body = await slackApi({ token: "xoxp-1" }, mock.options())("conversations.list");
    expect(body["channels"]).toEqual([]);
    expect(mock.sleeps).toEqual([2000]);
    expect(mock.callsTo("conversations.list")).toHaveLength(2);
  });

  test("gives up as rate_limited when 429 persists", async () => {
    mock.handle("search.messages", () => new Response("", { status: 429 }));
    const error = await rejection(slackApi({ token: "xoxp-1" }, mock.options())("search.messages"));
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
    const error = await rejection(slackApi({ token: "xoxp-1" }, mock.options())("auth.test"));
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ kind });
  });

  test("reports an unreachable server as a network error", async () => {
    const options = mock.options();
    await mock.stop();
    const error = await rejection(slackApi({ token: "xoxp-1" }, options)("auth.test"));
    expect(error).toMatchObject({ kind: "network" });
  });
});
