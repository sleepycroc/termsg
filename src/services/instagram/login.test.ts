import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FAKE_USER_AGENT,
  fakeBrowser,
  type FakeBrowser,
  type FakeCookie,
} from "../../auth/cookie-login.test-support.ts";
import { NO_STEPS } from "../../config/fixtures.test-support.ts";
import type { Credentials, LoginContext, LoginStep } from "../../core/adapter.ts";
import { CHALLENGE_TEXT } from "./login-check.ts";
import { DECLINE_COOKIES_SCRIPT } from "./login-page.ts";
import { browserLogin, INSTAGRAM_LOGIN } from "./login.ts";

const BROWSER = "/Applications/Fake.app/Contents/MacOS/Fake";
const LOGIN = INSTAGRAM_LOGIN.url;
const INBOX = "https://www.instagram.com/direct/inbox/";
const ig = (name: string, value: string): FakeCookie => ({
  name,
  value,
  domain: ".instagram.com",
});
const SESSION = [ig("sessionid", "111%3Aabc"), ig("csrftoken", "csrf-1"), ig("ds_user_id", "111")];
const DEVICE = {
  mid: "mid-1",
  ig_did: "did-1",
  datr: "datr-1",
  shbid: '"123\\054111"',
  shbts: '"456\\054111"',
  rur: '"CLN\\054111\\054789:01f"',
};
const COOKIES = [
  ...SESSION,
  ...Object.entries(DEVICE).map(([name, value]) => ig(name, value)),
  ig("wd", "800x600"),
  { name: "datr", value: "facebook-datr", domain: ".facebook.com" },
];

/** A main-frame navigation the page reports on a tick, or a child frame's with `parentId`. */
type Navigation = string | { readonly url: string; readonly parentId: string } | undefined;

let browser: FakeBrowser | undefined;
let stateDir = "";
afterEach(async () => {
  await browser?.stop();
  browser = undefined;
  if (stateDir !== "") await rm(stateDir, { recursive: true, force: true });
  stateDir = "";
});

interface Scenario {
  readonly navigations: readonly Navigation[];
  readonly replies?: readonly Response[];
  readonly previous?: Credentials;
}

/**
 * Runs the login in a fake browser holding `COOKIES`. Tick `n` reports `navigations[n]`; a tick
 * past the script fails the login, so a login that would wait forever fails instead.
 */
async function runLogin(scenario: Scenario) {
  await browser?.stop();
  const fake = fakeBrowser({ cookies: [COOKIES] });
  browser = fake;
  stateDir ||= await mkdtemp(join(tmpdir(), "termsg-ig-login-"));
  const fetched: Request[] = [];
  const shown: LoginStep[] = [];
  const replies = [...(scenario.replies ?? [])];
  let ticks = 0;
  const method = browserLogin({
    ...INSTAGRAM_LOGIN,
    launch: fake.launch,
    async tick() {
      if (ticks >= scenario.navigations.length) throw new Error("the login never finished");
      const navigation = scenario.navigations[ticks];
      ticks += 1;
      if (navigation === undefined) return;
      const frame =
        typeof navigation === "string"
          ? { id: "main", url: navigation }
          : { id: "child", ...navigation };
      fake.pageEvent("Page.frameNavigated", { frame });
    },
    async fetch(request) {
      fetched.push(request);
      return replies.shift() ?? new Response("inbox", { status: 200 });
    },
  });
  const ctx: LoginContext = {
    ...NO_STEPS,
    credentials: {},
    stateDir,
    oauth: {},
    log: () => {},
    saveCredentials: async () => {},
    signal: new AbortController().signal,
    browserPath: BROWSER,
    openUrl: async () => {},
    waiting: () => {},
    show: (step) => shown.push(step),
    ...(scenario.previous === undefined ? {} : { previous: scenario.previous }),
  };
  const filled = await method.run(ctx);
  return { fake, fetched, shown, filled, ticks };
}

describe("the Instagram browser login", () => {
  test("cookies alone do not finish it; a logged-in main-frame URL with them does", async () => {
    const run = await runLogin({
      navigations: [undefined, LOGIN, { url: INBOX, parentId: "main" }, INBOX],
    });

    expect(run.ticks).toBe(4);
    expect(run.fake.cookieCalls()).toBe(4);
    expect(run.fetched.map((request) => [request.url, request.redirect])).toEqual([
      [INBOX, "manual"],
    ]);
    expect(run.fetched[0]?.headers.get("user-agent")).toBe(NO_STEPS.userAgent);
    expect(run.fetched[0]?.headers.get("cookie")).toContain(
      "sessionid=111%3Aabc; csrftoken=csrf-1",
    );
    expect(run.filled).toEqual({
      sessionid: "111%3Aabc",
      csrftoken: "csrf-1",
      ds_user_id: "111",
      deviceCookies: JSON.stringify(DEVICE),
      userAgent: FAKE_USER_AGENT,
    });
    expect(run.fake.opened).toEqual([LOGIN]);
  });

  test("declines the cookie banner and asks for the desktop layout before the page loads", async () => {
    const { fake } = await runLogin({ navigations: [INBOX] });

    expect(fake.scripts).toEqual([DECLINE_COOKIES_SCRIPT]);
    const before = (method: string) =>
      fake.methods.indexOf(method) !== -1 &&
      fake.methods.indexOf(method) < fake.methods.indexOf("Page.navigate");
    expect(before("Page.addScriptToEvaluateOnNewDocument")).toBe(true);
    expect(before("Page.enable")).toBe(true);
    expect(before("Emulation.setDeviceMetricsOverride")).toBe(true);
  });

  test("a second login preloads mid, ig_did and datr the first one stored", async () => {
    const first = await runLogin({ navigations: [INBOX] });
    expect(first.fake.methods).not.toContain("Storage.setCookies");

    const second = await runLogin({ navigations: [INBOX], previous: first.filled });

    const cookie = (name: string, value: string) => ({
      name,
      value,
      domain: "instagram.com",
      path: "/",
      secure: true,
    });
    expect(second.fake.preloaded).toEqual([
      cookie("mid", DEVICE.mid),
      cookie("ig_did", DEVICE.ig_did),
      cookie("datr", DEVICE.datr),
    ]);
    expect(second.fake.methods.indexOf("Storage.setCookies")).toBeLessThan(
      second.fake.methods.indexOf("Page.navigate"),
    );
  });

  test("a challenge redirect reopens the window there and checks again once it led back", async () => {
    const challenge = "https://www.instagram.com/challenge/AbC/?next=%2Fdirect%2Finbox%2F";
    const run = await runLogin({
      navigations: [INBOX, undefined, challenge, undefined, "https://www.instagram.com/"],
      replies: [
        new Response(null, {
          status: 302,
          headers: { location: "/challenge/AbC/?next=%2Fdirect%2Finbox%2F" },
        }),
      ],
    });

    expect(run.fake.opened).toEqual([LOGIN, challenge]);
    expect(run.shown).toEqual([{ kind: "text", text: CHALLENGE_TEXT }]);
    expect(run.fetched).toHaveLength(2);
    expect(run.ticks).toBe(5);
    expect(run.filled["sessionid"]).toBe("111%3Aabc");
  });
});
