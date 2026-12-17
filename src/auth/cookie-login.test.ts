import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { AdapterError } from "../core/errors.ts";
import {
  CANCELLED_TEXT,
  cookieLogin,
  findBrowser,
  type BrowserSearch,
  type CookieLoginOptions,
} from "./cookie-login.ts";
import {
  fakeBrowser,
  type FakeBrowser,
  type FakeBrowserScript,
} from "./cookie-login.test-support.ts";

const BROWSER = "/Applications/Fake.app/Contents/MacOS/Fake";
const NAMES = ["sessionid", "csrftoken", "ds_user_id"];
const SITE = "instagram.com";
const ALL = [
  { name: "sessionid", value: "111%3Aabc", domain: ".instagram.com" },
  { name: "csrftoken", value: "csrf-1", domain: ".instagram.com" },
  { name: "ds_user_id", value: "111", domain: "www.instagram.com" },
  { name: "sessionid", value: "elsewhere", domain: ".example.com" },
  { name: "mid", value: "m-1", domain: ".instagram.com" },
];

let browsers: FakeBrowser[] = [];
afterEach(async () => {
  await Promise.all(browsers.map((browser) => browser.stop()));
  browsers = [];
});

function setup(script: FakeBrowserScript, onTick: (tick: number) => void = () => {}) {
  const browser = fakeBrowser(script);
  browsers.push(browser);
  const controller = new AbortController();
  let ticks = 0;
  let waited = 0;
  const options: CookieLoginOptions = {
    browser: BROWSER,
    url: "https://www.instagram.com/accounts/login/",
    domain: SITE,
    names: NAMES,
    signal: controller.signal,
    waiting: () => (waited += 1),
    tick: async () => onTick(++ticks),
    launch: browser.launch,
  };
  return { browser, controller, options, ticks: () => ticks, waited: () => waited };
}

describe("cookieLogin", () => {
  test("returns the cookies once all are set, closes the browser, then removes its profile", async () => {
    const run = setup({ cookies: [[], ALL.slice(1, 2), ALL] });
    const cookies = await cookieLogin(run.options);

    expect(cookies).toEqual({ sessionid: "111%3Aabc", csrftoken: "csrf-1", ds_user_id: "111" });
    expect(run.ticks()).toBe(3);
    expect(run.browser.cookieCalls()).toBe(3);
    expect(run.waited()).toBe(1);
    expect(run.browser.methods).toEqual([
      "Target.setDiscoverTargets",
      "Storage.getCookies",
      "Storage.getCookies",
      "Storage.getCookies",
      "Browser.close",
    ]);
    const [command] = run.browser.commands;
    const profile = run.browser.profile();
    expect(command).toEqual([
      BROWSER,
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      "--no-first-run",
      "--no-default-browser-check",
      "https://www.instagram.com/accounts/login/",
    ]);
    expect(profile).toContain("termsg-browser-");
    expect(existsSync(profile)).toBe(false);
    expect(run.browser.kills).toEqual([]);
  });

  test("an abort rejects with its reason, closes the browser and removes the profile", async () => {
    const run = setup({}, (tick) => tick === 2 && run.controller.abort());
    expect(await rejectionOf(cookieLogin(run.options))).toMatchObject({ name: "AbortError" });
    expect(run.browser.methods.at(-1)).toBe("Browser.close");
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("the browser quitting before the cookies is a cancel", async () => {
    const run = setup({}, (tick) => tick === 2 && run.browser.quit());
    const error = await rejectionOf(cookieLogin(run.options));
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ kind: "auth", message: CANCELLED_TEXT });
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("closing the last window is a cancel even though the browser keeps running", async () => {
    const run = setup({}, (tick) => tick === 2 && run.browser.closePage());
    expect(await rejectionOf(cookieLogin(run.options))).toMatchObject({
      kind: "auth",
      message: CANCELLED_TEXT,
    });
    expect(run.browser.methods.at(-1)).toBe("Browser.close");
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("the browser's own onboarding page closing before the login page opens is no cancel", async () => {
    const run = setup({ onboarding: true, cookies: [[], [], ALL] }, (tick) => {
      if (tick === 1) run.browser.closeOnboarding();
      if (tick === 2) run.browser.openLoginPage();
    });
    expect(await cookieLogin(run.options)).toMatchObject({ ds_user_id: "111" });
    expect(run.ticks()).toBe(3);
  });

  test("a browser that exits before DevToolsActivePort did not open the temp profile", async () => {
    const run = setup({ exitsAtLaunch: true });
    expect(await rejectionOf(cookieLogin(run.options))).toMatchObject({
      kind: "unavailable",
      message: "Fake가 임시 프로필로 열리지 않았어요",
    });
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("no DevToolsActivePort before the launch timeout is unavailable and the browser is stopped", async () => {
    const run = setup({ writesPort: false });
    const error = await rejectionOf(cookieLogin({ ...run.options, launchTimeoutMs: 1 }));
    expect(error).toMatchObject({
      kind: "unavailable",
      message: "Fake가 임시 프로필로 열리지 않았어요",
    });
    expect(run.browser.kills.map((kill) => kill.signal)).toEqual(["SIGTERM"]);
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("a browser ignoring Browser.close is killed after the timeout, before its profile goes", async () => {
    const run = setup({ cookies: [ALL], ignoresClose: true });
    await cookieLogin({ ...run.options, closeTimeoutMs: 1 });
    expect(run.browser.kills).toEqual([{ signal: "SIGKILL", profileExisted: true }]);
    expect(existsSync(run.browser.profile())).toBe(false);
  });
});

function search(platform: NodeJS.Platform, installed: readonly string[]): BrowserSearch {
  return {
    platform,
    home: "/Users/owner",
    exists: (path) => installed.includes(path),
    which: (command) => (installed.includes(command) ? `/usr/bin/${command}` : null),
  };
}

const app = (dir: string, name: string) => `${dir}/${name}.app/Contents/MacOS/${name}`;

describe("findBrowser", () => {
  test("browserPath wins over every installed browser; a blank one is ignored", () => {
    const mac = search("darwin", [app("/Applications", "Google Chrome")]);
    expect(findBrowser(" /opt/my/chrome ", mac)).toBe("/opt/my/chrome");
    expect(findBrowser("  ", mac)).toBe(app("/Applications", "Google Chrome"));
  });

  test("macOS tries the list in order under /Applications, then ~/Applications", () => {
    const both = [app("/Applications", "Aside"), app("/Applications", "Arc")];
    expect(findBrowser(undefined, search("darwin", both))).toBe(app("/Applications", "Arc"));
    const dia = [app("/Applications", "Dia"), app("/Applications", "Aside")];
    expect(findBrowser(undefined, search("darwin", dia))).toBe(app("/Applications", "Aside"));
    const home = [
      app("/Users/owner/Applications", "Google Chrome"),
      app("/Applications", "Vivaldi"),
    ];
    expect(findBrowser(undefined, search("darwin", home))).toBe(app("/Applications", "Vivaldi"));
    expect(
      findBrowser(undefined, search("darwin", [app("/Users/owner/Applications", "Arc")])),
    ).toBe(app("/Users/owner/Applications", "Arc"));
  });

  test("Linux takes the first command on PATH", () => {
    const linux = search("linux", ["brave-browser", "chromium"]);
    expect(findBrowser(undefined, linux)).toBe("/usr/bin/chromium");
  });

  test("no browser asks for browserPath", () => {
    expect(() => findBrowser(undefined, search("darwin", []))).toThrow(
      new AdapterError(
        "unavailable",
        "크로미움 계열 브라우저를 찾지 못했어요. config.json의 browserPath에 브라우저 실행 파일 경로를 적어 주세요",
      ),
    );
    expect(() => findBrowser(undefined, search("win32", ["chrome"]))).toThrow(AdapterError);
  });
});
