import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FAKE_USER_AGENT,
  fakeBrowser,
  type FakeBrowser,
} from "../../auth/cookie-login.test-support.ts";
import { DEFAULT_SLACK_OPTIONS, type SlackOptions } from "./config.ts";
import { localConfigToken, sessionBrowser } from "./session-browser.ts";
import { D_COOKIE, scriptedLogin } from "./session.test-support.ts";

const SIGNIN = "http://127.0.0.1:9/signin";
const TOKEN = "xoxc-10-20-30-abcdef";
const D = { name: "d", value: D_COOKIE, domain: "127.0.0.1" };
const OTHER_D = { name: "d", value: "elsewhere", domain: "example.com" };

let browser: FakeBrowser;
let stateDir = "";

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), "termsg-slack-browser-"));
});

afterEach(async () => {
  await browser.stop();
  await rm(stateDir, { recursive: true, force: true });
});

/** The browser login on `browser`, whose page sends `postData` on every tick until it ends. */
function login(postData: string, onTick = () => {}): ReturnType<typeof sessionBrowser> {
  const options: SlackOptions = {
    ...DEFAULT_SLACK_OPTIONS,
    signinUrl: SIGNIN,
    browser: {
      launch: browser.launch,
      tick: async () => {
        onTick();
        browser.pageEvent("Network.requestWillBeSent", {
          request: { url: "http://127.0.0.1:9/api/client.boot", postData },
        });
      },
    },
  };
  return sessionBrowser(options);
}

function loginContext() {
  const { ctx } = scriptedLogin([]);
  return { ...ctx, stateDir, browserPath: "/Applications/Fake.app/Contents/MacOS/Fake" };
}

describe("slack browser login", () => {
  test("captures the token from a request body, the d cookie and the browser's own UA", async () => {
    browser = fakeBrowser({ cookies: [[OTHER_D], [OTHER_D, D]] });

    const filled = await login(`token=${TOKEN}&_x_reason=boot`)(loginContext());

    expect(filled).toEqual({
      sessionToken: TOKEN,
      sessionCookie: D_COOKIE,
      userAgent: FAKE_USER_AGENT,
    });
    expect(browser.opened).toEqual([SIGNIN]);
    expect(browser.methods).toContain("Network.enable");
    expect(browser.methods).toContain("Runtime.evaluate");
  });

  test("keeps waiting while the page has sent no token", async () => {
    browser = fakeBrowser({ cookies: [[D]] });
    const ctx = loginContext();
    const controller = new AbortController();
    const stopAfterThreeChecks = () => {
      if (browser.cookieCalls() >= 3) controller.abort(new Error("stopped by the test"));
    };
    const running = login(
      "token=none",
      stopAfterThreeChecks,
    )({ ...ctx, signal: controller.signal });

    expect(await running.catch((error: unknown) => error)).toMatchObject({
      message: "stopped by the test",
    });
  });

  test("opens an SSO workspace at its own URL", async () => {
    browser = fakeBrowser({ cookies: [[D]] });
    await login(`token=${TOKEN}`)(loginContext(), {
      url: "http://127.0.0.1:9/ws/T5",
      teamId: "T5",
    });
    expect(browser.opened).toEqual(["http://127.0.0.1:9/ws/T5"]);
  });
});

describe("localConfigToken", () => {
  const config = JSON.stringify({
    lastActiveTeamId: "T2",
    teams: {
      T1: { token: "xoxc-1-1-1-one", domain: "one" },
      T2: { token: "xoxc-2-2-2-two", url: "https://two.slack.com/" },
    },
  });

  test("prefers the wanted team, then the last active one", () => {
    expect(localConfigToken(config, "T1")).toEqual({ token: "xoxc-1-1-1-one", teamDomain: "one" });
    expect(localConfigToken(config)).toEqual({ token: "xoxc-2-2-2-two", teamDomain: "two" });
  });

  test("ignores a value that is not a Slack config", () => {
    expect(localConfigToken("not json")).toBeUndefined();
    expect(
      localConfigToken(JSON.stringify({ teams: { T1: { token: "xoxp-1" } } })),
    ).toBeUndefined();
  });
});
