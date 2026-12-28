import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { serviceDefinitions } from "../registry.ts";
import { context, startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { createSlackService } from "./service.ts";

const FULL_SESSION = { sessionToken: "xoxc-1", sessionCookie: "xoxd-1", userAgent: "UA" };

let mock: SlackMock;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
});

afterEach(async () => {
  await mock.stop();
});

describe("slack service", () => {
  test("is registered with its credential fields", () => {
    const slack = serviceDefinitions.find((s) => s.id === "slack");
    const fields = slack?.credentials.map((f) => [
      f.key,
      f.secret,
      f.optional ?? false,
      f.hidden ?? false,
    ]);
    expect(fields).toEqual([
      ["userToken", true, true, false],
      ["appToken", true, true, false],
      ["sessionToken", true, false, true],
      ["sessionCookie", true, false, true],
      ["userAgent", false, false, true],
      ["teamDomain", false, false, true],
    ]);
    expect(slack?.logins?.map((login) => [login.id, login.label])).toEqual([
      ["email", "이메일 코드"],
      ["browser", "브라우저"],
      ["import", "맥에 로그인된 앱에서 가져오기"],
      ["oauth", "공식 앱(OAuth)"],
    ]);
  });

  test("verify names the account from auth.test", async () => {
    const service = createSlackService(mock.options());
    expect(await service.verify(context({ userToken: "xoxp-owner" }))).toEqual({
      account: "owner @ Acme",
    });
    expect(mock.callsTo("auth.test")[0]?.authorization).toBe("Bearer xoxp-owner");
  });

  test("verify checks the app token by opening a Socket Mode connection", async () => {
    mock.handle("apps.connections.open", () => ({ ok: false, error: "invalid_auth" }));
    const service = createSlackService(mock.options());
    const error = await rejection(
      service.verify(context({ userToken: "xoxp-owner", appToken: "xapp-bad" })),
    );
    expect(error).toMatchObject({ kind: "auth" });
  });

  test("verify checks a session with its cookie and login UA", async () => {
    const service = createSlackService(mock.options());
    const session = { sessionToken: "xoxc-1", sessionCookie: "xoxd-1", userAgent: "LoginUA/1" };
    expect(await service.verify(context(session))).toEqual({ account: "owner @ Acme" });
    expect(mock.callsTo("auth.test")[0]).toMatchObject({
      authorization: "Bearer xoxc-1",
      cookie: "d=xoxd-1",
      userAgent: "LoginUA/1",
    });
  });

  test.each([
    ["both an app token and a session", { userToken: "xoxp-1", ...FULL_SESSION }],
    ["a session with an app-level token", { appToken: "xapp-1", ...FULL_SESSION }],
    ["a session without its cookie", { sessionToken: "xoxc-1", userAgent: "UA" }],
    ["a session without its UA", { sessionToken: "xoxc-1", sessionCookie: "xoxd-1" }],
    ["no token at all", {}],
  ])("verify rejects %s before calling Slack", async (_case, credentials) => {
    const service = createSlackService(mock.options());
    expect(await rejection(service.verify(context(credentials)))).toMatchObject({ kind: "auth" });
    expect(mock.calls).toHaveLength(0);
  });

  test("verify rejects a token of the wrong type before calling Slack", async () => {
    const service = createSlackService(mock.options());
    const error = await rejection(service.verify(context({ userToken: "xoxb-bot" })));
    expect(error).toMatchObject({ kind: "auth" });
    expect(mock.calls).toHaveLength(0);
  });
});
