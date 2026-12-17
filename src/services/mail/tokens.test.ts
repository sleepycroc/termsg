import { describe, expect, test } from "bun:test";
import type { Credentials } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { FakeImapServer } from "./imap-fakes.test-support.ts";
import { createImapStore } from "./imap.ts";
import { resolveAccount } from "./presets.ts";
import { oauthTokens, REFRESH_EARLY_MS, type TokenSourceOptions } from "./tokens.ts";

const HOUR_S = 3600;
const HOUR_MS = HOUR_S * 1000;

/** A token endpoint answering each refresh from `answers`, then `access-<n>` for an hour. */
function tokenEndpoint(answers: { status: number; body: unknown }[] = []) {
  const forms: URLSearchParams[] = [];
  const fetch: TokenSourceOptions["fetch"] = async (_url, init) => {
    forms.push(init.body instanceof URLSearchParams ? init.body : new URLSearchParams());
    const answer = answers.shift() ?? {
      status: 200,
      body: { access_token: `access-${forms.length}`, expires_in: HOUR_S },
    };
    return Response.json(answer.body, { status: answer.status });
  };
  return { fetch, forms };
}

function setup(answers?: { status: number; body: unknown }[]) {
  const endpoint = tokenEndpoint(answers);
  const saved: Credentials[] = [];
  const clock = { now: 0 };
  const tokens = oauthTokens({
    tokenUrl: "http://127.0.0.1:1/token",
    client: { clientId: "client-1", clientSecret: "secret-1" },
    scope: undefined,
    refreshToken: "refresh-1",
    fetch: endpoint.fetch,
    now: () => clock.now,
    save: async (update) => {
      saved.push(update);
    },
  });
  return { tokens, forms: endpoint.forms, saved, clock };
}

describe("OAuth access tokens", () => {
  test("a cached token is reused until a minute before it ends; from then on it is refreshed once before the IMAP connect", async () => {
    const { tokens, forms, clock } = setup();
    const server = new FakeImapServer();
    const account = resolveAccount(
      { address: "me@gmail.com", authMethod: "google", oauthRefreshToken: "refresh-1" },
      () => tokens,
    );
    const store = createImapStore(account, {
      createClient: server.createClient,
      log: () => {},
      delay: async () => {},
    });
    await store.recent("inbox", 10);
    clock.now = HOUR_MS - REFRESH_EARLY_MS - 1;
    expect(await tokens.token()).toBe("access-1");
    expect(forms).toHaveLength(1);

    clock.now = HOUR_MS - REFRESH_EARLY_MS;
    server.clients[0]?.close();
    await store.recent("inbox", 10);
    expect(forms).toHaveLength(2);
    expect(server.options.map((options) => options.auth)).toEqual([
      { user: "me@gmail.com", accessToken: "access-1" },
      { user: "me@gmail.com", accessToken: "access-2" },
    ]);
    expect(forms[0]?.get("grant_type")).toBe("refresh_token");
    expect(forms[0]?.get("refresh_token")).toBe("refresh-1");
    expect(forms[0]?.get("client_secret")).toBe("secret-1");
  });

  test("callers waiting at once share one refresh, and renew refreshes a token that has not expired", async () => {
    const { tokens, forms } = setup();
    expect(await Promise.all([tokens.token(), tokens.token()])).toEqual(["access-1", "access-1"]);
    expect(forms).toHaveLength(1);
    expect(await tokens.token(true)).toBe("access-2");
  });

  test("a rotated refresh token is saved and used for the next refresh", async () => {
    const { tokens, forms, saved } = setup([
      { status: 200, body: { access_token: "a", refresh_token: "refresh-2", expires_in: HOUR_S } },
    ]);
    await tokens.token();
    await tokens.token(true);
    expect(saved).toEqual([{ oauthRefreshToken: "refresh-2" }]);
    expect(forms[1]?.get("refresh_token")).toBe("refresh-2");
  });

  test("a refused refresh is an auth error asking to reconnect, without quoting a token", async () => {
    const { tokens } = setup([{ status: 400, body: { error: "invalid_grant" } }]);
    const failure = await rejection(tokens.token());
    expect(failure).toMatchObject({ kind: "auth" });
    const message = failure instanceof Error ? failure.message : "";
    expect(message).toContain("/연결 메일");
    expect(message).not.toContain("refresh-1");
  });

  test("a token server failure is unavailable, not a revoked login", async () => {
    const { tokens } = setup([{ status: 503, body: {} }]);
    expect(await rejection(tokens.token())).toMatchObject({ kind: "unavailable" });
  });
});
