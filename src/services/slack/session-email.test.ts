import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LoginContext } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { startSlackMock, type SlackMock } from "./mock.test-support.ts";
import type { BrowserTarget } from "./session-browser.ts";
import { CAPTCHA_TEXT, emailLogin, foundWorkspaces, SSO_TEXT } from "./session-email.ts";
import {
  D_COOKIE,
  EMAIL,
  EMAIL_CODE,
  LOGIN_UA,
  scriptedLogin,
  serveSignIn,
  sessionTokenOf,
  TWO_FACTOR_PIN,
} from "./session.test-support.ts";

const FROM_BROWSER = {
  sessionToken: "xoxc-from-browser",
  sessionCookie: "d-from-browser",
  userAgent: "BrowserUA",
};

let mock: SlackMock;
let browserRuns: (BrowserTarget | undefined)[];

beforeEach(() => {
  mock = startSlackMock();
  browserRuns = [];
});

afterEach(async () => {
  await mock.stop();
});

const browser = async (_ctx: LoginContext, target?: BrowserTarget) => {
  browserRuns.push(target);
  return FROM_BROWSER;
};

const login = () => emailLogin(mock.options(), browser);

describe("slack email code login", () => {
  test("confirms the emailed code, offers both workspaces once and connects the chosen one", async () => {
    serveSignIn(mock);
    const steps = scriptedLogin([EMAIL, EMAIL_CODE], "T2");

    const filled = await login()(steps.ctx);

    expect(filled).toEqual({
      sessionToken: sessionTokenOf("T2"),
      sessionCookie: D_COOKIE,
      userAgent: LOGIN_UA,
      teamDomain: "side-project",
    });
    expect(steps.asked.map((prompt) => [prompt.label, prompt.secret === true])).toEqual([
      ["이메일", false],
      ["이메일 인증 코드", true],
    ]);
    expect(steps.asked[1]?.help).toContain(EMAIL);
    expect(steps.choices).toEqual([
      {
        label: "워크스페이스",
        options: [
          { id: "T1", label: "Acme (acme)" },
          { id: "T2", label: "Side project (side-project)" },
        ],
      },
    ]);
    expect(mock.calls.map((call) => call.method)).toEqual([
      "signup.checkEmail",
      "signup.confirmEmail",
      "signin.confirmCode",
      "signin.findWorkspaces",
      "auth.loginMagicBulk",
    ]);
    expect(mock.callsTo("signin.confirmCode")[0]?.params).toMatchObject({
      email: EMAIL,
      code: EMAIL_CODE,
    });
    expect(mock.callsTo("auth.loginMagicBulk")[0]?.params).toMatchObject({
      magic_tokens: "magic-T2",
      ssb: "1",
    });
    expect(mock.calls.every((call) => call.userAgent === LOGIN_UA)).toBe(true);
    expect(mock.calls.slice(1).every((call) => call.cookie?.includes("b=browser-1"))).toBe(true);
    expect(browserRuns).toEqual([]);
  });

  test("a workspace with 2FA asks its code and logs in through auth.loginMagic", async () => {
    serveSignIn(mock, { teams: [{ id: "T9", name: "Secure", twoFactor: true }] });
    const steps = scriptedLogin([EMAIL, EMAIL_CODE, TWO_FACTOR_PIN]);

    const filled = await login()(steps.ctx);

    expect(filled).toMatchObject({ sessionToken: sessionTokenOf("T9"), sessionCookie: D_COOKIE });
    expect(steps.asked.at(-1)).toMatchObject({ label: "2단계 인증 코드", secret: true });
    expect(mock.callsTo("auth.loginMagic").map((call) => call.params["two_factor_pin"])).toEqual([
      undefined,
      TWO_FACTOR_PIN,
    ]);
    expect(mock.callsTo("auth.loginMagicBulk")).toHaveLength(0);
  });

  test("a CAPTCHA moves the whole login to the browser before any code is sent", async () => {
    serveSignIn(mock, { captcha: true });
    const steps = scriptedLogin([EMAIL]);

    expect(await login()(steps.ctx)).toEqual(FROM_BROWSER);

    expect(browserRuns).toEqual([undefined]);
    expect(steps.shown).toEqual([{ kind: "text", text: CAPTCHA_TEXT }]);
    expect(mock.callsTo("signup.confirmEmail")).toHaveLength(0);
  });

  test("an SSO workspace moves only itself to the browser, at its own URL", async () => {
    serveSignIn(mock, { teams: [{ id: "T5", name: "Corp", sso: true }] });
    const steps = scriptedLogin([EMAIL, EMAIL_CODE]);

    expect(await login()(steps.ctx)).toEqual(FROM_BROWSER);

    expect(browserRuns).toEqual([{ url: new URL("/ws/T5", mock.root).href, teamId: "T5" }]);
    expect(steps.shown).toEqual([{ kind: "text", text: SSO_TEXT("Corp") }]);
    expect(mock.callsTo("auth.loginMagicBulk")).toHaveLength(0);
  });

  test("a wrong code fails as auth and offers nothing", async () => {
    serveSignIn(mock);
    const steps = scriptedLogin([EMAIL, "WRONG-1"]);

    const error = await rejection(login()(steps.ctx));

    expect(error).toMatchObject({
      kind: "auth",
      message: "Slack signin.confirmCode failed: invalid_code",
    });
    expect(steps.choices).toEqual([]);
  });
});

describe("foundWorkspaces", () => {
  test("lists teams and org teams once each, in order", () => {
    const found = foundWorkspaces({
      current_teams: [
        {
          teams: [
            { id: "T1", name: "A" },
            { id: "T2", name: "B" },
          ],
        },
      ],
      current_orgs: [{ org: { id: "E1", name: "Org" }, teams: [{ id: "T2", name: "B" }] }],
    });
    expect(found.map((team) => team.id)).toEqual(["T1", "T2", "E1"]);
  });
});
