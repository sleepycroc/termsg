import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CdpParams } from "./cdp.ts";
import { cookieLogin, headlessLaunch, type LoginState } from "./cookie-login.ts";
import { FAKE_USER_AGENT, fakeBrowser, type FakeBrowser } from "./cookie-login.test-support.ts";

const BROWSER = "/Applications/Fake.app/Contents/MacOS/Fake";
const LOGIN_URL = "https://login.example.com/";
const PRELOAD = { name: "locale", value: "ko", domain: ".example.com", path: "/" };
const SESSION_COOKIE = { name: "session", value: "s-1", domain: ".example.com" };

let browser: FakeBrowser | undefined;
let root = "";
afterEach(async () => {
  await browser?.stop();
  browser = undefined;
  await rm(root, { recursive: true, force: true });
});

function options(fake: FakeBrowser) {
  root = mkdtempSync(join(tmpdir(), "termsg-cookie-hooks-"));
  return {
    browser: BROWSER,
    url: LOGIN_URL,
    profiles: join(root, "login-profiles"),
    signal: new AbortController().signal,
    waiting: () => {},
    tick: async () => {},
    launch: fake.launch,
  };
}

describe("cookieLogin hooks", () => {
  test("preloads cookies, then runs init scripts and onPage on the page's session before it loads", async () => {
    browser = fakeBrowser({ cookies: [[], [PRELOAD, SESSION_COOKIE]] });
    const fake = browser;
    const events: CdpParams[] = [];
    const states: LoginState[] = [];
    const result = await cookieLogin({
      ...options(fake),
      preloadCookies: [PRELOAD],
      initScripts: ["window.termsg = 1"],
      async onPage(session) {
        session.on("Network.requestWillBeSent", (params) => events.push(params));
        await session.call("Network.enable");
        fake.pageEvent("Network.requestWillBeSent", { requestId: "r-1" });
        fake.pageEvent("Network.responseReceived", { requestId: "r-1" });
      },
      async done(state, session) {
        states.push(state);
        await session.call("Runtime.evaluate", { expression: "1" });
        return state.cookies.find((cookie) => cookie.name === "session")?.value;
      },
    });

    expect(result).toEqual({ value: "s-1", userAgent: FAKE_USER_AGENT });
    expect(fake.preloaded).toEqual([PRELOAD]);
    expect(fake.scripts).toEqual(["window.termsg = 1"]);
    expect(events).toEqual([{ requestId: "r-1" }]);
    expect(states.map((state) => state.url)).toEqual([LOGIN_URL, LOGIN_URL]);
    expect(states[1]?.cookies).toEqual([PRELOAD, SESSION_COOKIE]);
    expect(fake.opened).toEqual([LOGIN_URL]);
    expect(fake.attached).toEqual([{ targetId: "page-1", flatten: true }]);
    expect(fake.methods).toEqual([
      "Target.setDiscoverTargets",
      "Browser.getVersion",
      "Storage.setCookies",
      "Target.createTarget",
      "Target.attachToTarget",
      "Page.addScriptToEvaluateOnNewDocument",
      "Network.enable",
      "Page.navigate",
      "Storage.getCookies",
      "Runtime.evaluate",
      "Storage.getCookies",
      "Runtime.evaluate",
      "Browser.close",
    ]);
  });

  test("an onPage listener hears only its own session's events, until it is removed", async () => {
    browser = fakeBrowser({ cookies: [[SESSION_COOKIE]] });
    const fake = browser;
    const heard: unknown[] = [];
    await cookieLogin({
      ...options(fake),
      async onPage(session) {
        const off = session.on("Page.frameNavigated", (params) => heard.push(params["n"]));
        fake.pageEvent("Page.frameNavigated", { n: 0 }, "session-of-another-page");
        fake.pageEvent("Page.frameNavigated", { n: 1 });
        await session.call("Page.enable");
        off();
        fake.pageEvent("Page.frameNavigated", { n: 2 });
      },
      done: async ({ cookies }) => (cookies.length > 0 ? true : undefined),
    });
    expect(heard).toEqual([1]);
  });

  test("headlessLaunch starts the command with --headless=new appended", async () => {
    root = mkdtempSync(join(tmpdir(), "termsg-headless-"));
    const args = join(root, "args");
    const script = `printf '%s\\n' "$@" > '${args}'`;
    const proc = headlessLaunch(["/bin/sh", "-c", script, "sh", "--no-first-run", "about:blank"]);
    await proc.exited;
    expect(await Bun.file(args).text()).toBe("--no-first-run\nabout:blank\n--headless=new\n");
  });
});
