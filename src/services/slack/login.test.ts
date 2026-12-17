import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { NO_STEPS } from "../../config/fixtures.test-support.ts";
import type { LoginContext } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { SLACK_API_BASE_URL } from "./api.ts";
import { DEFAULT_SLACK_OPTIONS, SLACK_LOGIN_PORT, type SlackOptions } from "./config.ts";
import { SLACK_CALLBACK_PATH, SLACK_USER_SCOPES, slackEndpoints, slackLogin } from "./login.ts";
import {
  browse,
  context,
  MOCK_CODE,
  occupyLoopbackPort,
  startSlackMock,
  type SlackMock,
} from "./mock.test-support.ts";

const MANIFEST = join(import.meta.dir, "../../../docs/services/slack-app-manifest.yml");
const CLIENT_ID = "123.456";

let mock: SlackMock;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("oauth.v2.access", () => ({
    ok: true,
    authed_user: { id: "U1", access_token: "xoxp-test", token_type: "user" },
  }));
});

afterEach(async () => {
  await mock.stop();
});

function loginContext(signal = new AbortController().signal): LoginContext {
  return {
    ...context({}),
    ...NO_STEPS,
    oauth: { slack: { clientId: CLIENT_ID } },
    signal,
    browserPath: undefined,
    openUrl: browse,
    waiting: () => {},
  };
}

describe("slack browser login", () => {
  test("authorizes with the manifest's user scopes and PKCE, then takes authed_user's token", async () => {
    const filled = await slackLogin(mock.options()).run(loginContext());
    expect(filled).toEqual({ userToken: "xoxp-test" });

    const authorize = mock.authorizes[0];
    const query = authorize?.searchParams;
    expect(query?.get("client_id")).toBe(CLIENT_ID);
    expect(query?.get("user_scope")?.split(",")).toEqual([...SLACK_USER_SCOPES]);
    expect(query?.has("scope")).toBe(false);
    expect(query?.get("code_challenge_method")).toBe("S256");
    const redirect = new URL(query?.get("redirect_uri") ?? "");
    expect([redirect.hostname, redirect.pathname]).toEqual(["localhost", SLACK_CALLBACK_PATH]);

    const exchange = mock.callsTo("oauth.v2.access")[0]?.params;
    expect(exchange).toMatchObject({
      code: MOCK_CODE,
      client_id: CLIENT_ID,
      redirect_uri: query?.get("redirect_uri"),
    });
    expect(exchange?.["code_verifier"]?.length).toBeGreaterThanOrEqual(43);
    expect(exchange).not.toHaveProperty("client_secret");
  });

  test("ok: false from oauth.v2.access is an auth error naming Slack's error", async () => {
    mock.handle("oauth.v2.access", () => ({ ok: false, error: "invalid_code" }));
    const error = await rejection(slackLogin(mock.options()).run(loginContext()));
    expect(error).toMatchObject({
      kind: "auth",
      message: "Slack oauth.v2.access failed: invalid_code",
    });
  });

  test("an answer without a user token is an auth error", async () => {
    mock.handle("oauth.v2.access", () => ({ ok: true, access_token: "xoxb-bot" }));
    const error = await rejection(slackLogin(mock.options()).run(loginContext()));
    expect(error).toMatchObject({ kind: "auth" });
  });

  test("a busy callback port is reported", async () => {
    const taken = occupyLoopbackPort();
    try {
      const options: SlackOptions = { ...mock.options(), loginPort: taken.port };
      const error = await rejection(slackLogin(options).run(loginContext()));
      expect(error).toMatchObject({
        kind: "unavailable",
        message: `${taken.port} 포트를 쓰는 중이에요`,
      });
      expect(mock.authorizes).toHaveLength(0);
    } finally {
      await taken.release();
    }
  });

  test("fills only the user token with the owner's Slack app and skips the session", () => {
    const login = slackLogin(DEFAULT_SLACK_OPTIONS);
    expect([login.fills, login.skips, login.provider({}), login.available({})]).toEqual([
      ["userToken"],
      ["sessionToken", "sessionCookie"],
      "slack",
      true,
    ]);
  });
});

describe("production endpoints and the shipped manifest", () => {
  test("production talks to slack.com on the manifest's redirect port", () => {
    expect(slackEndpoints(SLACK_API_BASE_URL)).toEqual({
      authorize: "https://slack.com/oauth/v2/authorize",
      token: "https://slack.com/api/oauth.v2.access",
    });
    expect(DEFAULT_SLACK_OPTIONS.baseUrl).toBe(SLACK_API_BASE_URL);
    expect(DEFAULT_SLACK_OPTIONS.loginPort).toBe(SLACK_LOGIN_PORT);
  });

  test("the manifest registers the callback, PKCE and the login's user scopes, no bot scope", async () => {
    const manifest: unknown = Bun.YAML.parse(await Bun.file(MANIFEST).text());
    expect(manifest).toMatchObject({
      oauth_config: {
        redirect_urls: [`http://localhost:${SLACK_LOGIN_PORT}${SLACK_CALLBACK_PATH}`],
        scopes: { user: [...SLACK_USER_SCOPES] },
        pkce_enabled: true,
      },
      settings: { socket_mode_enabled: true, token_rotation_enabled: false },
    });
    expect(manifest).not.toHaveProperty(["oauth_config", "scopes", "bot"]);
  });
});
