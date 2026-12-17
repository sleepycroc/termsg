import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { AdapterError } from "../core/errors.ts";
import { CANCELLED_TEXT, cookieLogin, type CookieLoginOptions } from "./cookie-login.ts";
import {
  fakeBrowser,
  type FakeBrowser,
  type FakeBrowserScript,
} from "./cookie-login.test-support.ts";

const BROWSER = "/Applications/Fake.app/Contents/MacOS/Fake";
const NAMES = ["sessionid", "csrftoken", "ds_user_id"];
const SITE = "instagram.com";
const LOGIN_URL = "https://www.instagram.com/accounts/login/";
const ALL = [
  { name: "sessionid", value: "111%3Aabc", domain: ".instagram.com" },
  { name: "csrftoken", value: "csrf-1", domain: ".instagram.com" },
  { name: "ds_user_id", value: "111", domain: "www.instagram.com" },
  { name: "sessionid", value: "elsewhere", domain: ".example.com" },
  { name: "mid", value: "m-1", domain: ".instagram.com" },
];

let browsers: FakeBrowser[] = [];
let roots: string[] = [];
afterEach(async () => {
  await Promise.all(browsers.map((browser) => browser.stop()));
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  browsers = [];
  roots = [];
});

function setup(script: FakeBrowserScript, onTick: (tick: number) => void = () => {}) {
  const browser = fakeBrowser(script);
  browsers.push(browser);
  const controller = new AbortController();
  let ticks = 0;
  let waited = 0;
  const root = mkdtempSync(join(tmpdir(), "termsg-cookie-test-"));
  roots.push(root);
  const options: CookieLoginOptions = {
    browser: BROWSER,
    url: LOGIN_URL,
    profiles: join(root, "login-profiles"),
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
      "Target.createTarget",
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
      "about:blank",
    ]);
    expect(run.browser.opened).toEqual([LOGIN_URL]);
    expect(profile.startsWith(join(run.options.profiles, "profile-"))).toBe(true);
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

  test("closing the login page is a cancel though the browser keeps its own page open", async () => {
    const run = setup({}, (tick) => tick === 2 && run.browser.closePage());
    expect(await rejectionOf(cookieLogin(run.options))).toMatchObject({
      kind: "auth",
      message: CANCELLED_TEXT,
    });
    expect(run.browser.methods.at(-1)).toBe("Browser.close");
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("opens the login page through Target.createTarget once an onboarding window is gone", async () => {
    const run = setup({ onboarding: true, cookies: [ALL] }, (tick) => {
      if (tick === 1) run.browser.finishOnboarding();
    });
    expect(await cookieLogin(run.options)).toMatchObject({ ds_user_id: "111" });
    expect(run.browser.opened).toEqual([LOGIN_URL]);
    expect(run.browser.commands[0]?.at(-1)).toBe("about:blank");
  });

  test("a helper the browser left running on its profile is ended before the profile goes", async () => {
    const run = setup({ cookies: [ALL] });
    const helpers: ReturnType<typeof Bun.spawn>[] = [];
    await cookieLogin({
      ...run.options,
      launch(command) {
        const browser = run.browser.launch(command);
        const argv0 = join(run.browser.profile(), "crash-handler");
        helpers.push(Bun.spawn(["/bin/sleep", "30"], { argv0 }));
        return browser;
      },
    });
    const [helper] = helpers;
    await helper?.exited;
    expect(helper?.signalCode).toBe("SIGKILL");
  });

  test("first removes profiles no browser uses any more, and only inside its own directory", async () => {
    const run = setup({ cookies: [ALL] });
    const exited = Bun.spawn(["true"]);
    await exited.exited;
    const profiles = run.options.profiles;
    const lockedBy = async (dir: string, pid: number) => {
      await mkdir(dir, { recursive: true });
      await symlink(`host-${pid}`, join(dir, "SingletonLock"));
    };
    await lockedBy(join(profiles, "profile-stale"), exited.pid);
    await lockedBy(join(profiles, "profile-in-use"), process.pid);
    await mkdir(join(profiles, "profile-starting"));
    await mkdir(join(profiles, "profile-never-started"));
    const hourAgo = new Date(Date.now() - 3_600_000);
    await utimes(join(profiles, "profile-never-started"), hourAgo, hourAgo);
    const outside = join(profiles, "..", "not-ours");
    await lockedBy(outside, exited.pid);

    await cookieLogin(run.options);
    expect((await readdir(profiles)).toSorted()).toEqual(["profile-in-use", "profile-starting"]);
    expect(existsSync(outside)).toBe(true);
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
