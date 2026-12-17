import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { mkdir, readdir, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { AdapterError } from "../core/errors.ts";
import {
  CANCELLED_TEXT,
  cookieLogin,
  cookiesNamed,
  type CookieLoginOptions,
} from "./cookie-login.ts";
import {
  FAKE_USER_AGENT,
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
  { name: "sessionid", value: "lookalike", domain: ".evilinstagram.com" },
  { name: "csrftoken", value: "lookalike", domain: "evilinstagram.com" },
  { name: "mid", value: "m-1", domain: ".instagram.com" },
];

/** A process whose command line names `argv0`, as Aside's crash handler names its profile. */
const sleeper = (argv0: string) => Bun.spawn(["/bin/sleep", "30"], { argv0 });
/** Still running: neither exited nor a zombie waiting to be reaped. */
async function running(proc: ReturnType<typeof sleeper>): Promise<boolean> {
  const state = (await Bun.$`ps -o stat= -p ${proc.pid}`.nothrow().quiet().text()).trim();
  return (
    proc.exitCode === null && proc.signalCode === null && state !== "" && !state.startsWith("Z")
  );
}

let browsers: FakeBrowser[] = [];
let roots: string[] = [];
let sleepers: ReturnType<typeof sleeper>[] = [];
afterEach(async () => {
  for (const proc of sleepers) proc.kill("SIGKILL");
  await Promise.all(sleepers.map((proc) => proc.exited));
  sleepers = [];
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
  const options: CookieLoginOptions<Record<string, string>> = {
    browser: BROWSER,
    url: LOGIN_URL,
    profiles: join(root, "login-profiles"),
    done: async ({ cookies }) => cookiesNamed(cookies, SITE, NAMES),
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
    const { value: cookies, userAgent } = await cookieLogin(run.options);

    expect(cookies).toEqual({ sessionid: "111%3Aabc", csrftoken: "csrf-1", ds_user_id: "111" });
    expect(Object.values(cookies)).not.toContain("lookalike");
    expect(userAgent).toBe(FAKE_USER_AGENT);
    expect(run.ticks()).toBe(3);
    expect(run.browser.cookieCalls()).toBe(3);
    expect(run.waited()).toBe(1);
    expect(run.browser.methods).toEqual([
      "Target.setDiscoverTargets",
      "Browser.getVersion",
      "Target.createTarget",
      "Target.attachToTarget",
      "Page.navigate",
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

  test("the browser closing a page of its own after the login page opened is no cancel", async () => {
    const run = setup({ cookies: [[], ALL] }, (tick) => tick === 1 && run.browser.closeOwnPage());
    expect((await cookieLogin(run.options)).value).toMatchObject({ ds_user_id: "111" });
    expect(run.ticks()).toBe(2);
  });

  test("a CDP error while reading the cookies is unavailable and still cleans up", async () => {
    const run = setup({ cookieError: true });
    expect(await rejectionOf(cookieLogin(run.options))).toMatchObject({
      kind: "unavailable",
      message: "브라우저에서 쿠키를 읽지 못했어요",
    });
    expect(run.browser.methods.at(-1)).toBe("Browser.close");
    expect(existsSync(run.browser.profile())).toBe(false);
  });

  test("opens the login page through Target.createTarget once an onboarding window is gone", async () => {
    const run = setup({ onboarding: true, cookies: [ALL] }, (tick) => {
      if (tick === 1) run.browser.finishOnboarding();
    });
    expect((await cookieLogin(run.options)).value).toMatchObject({ ds_user_id: "111" });
    expect(run.browser.opened).toEqual([LOGIN_URL]);
    expect(run.browser.commands[0]?.at(-1)).toBe("about:blank");
  });

  test("a helper the browser left running on its profile is ended before the profile goes", async () => {
    const run = setup({ cookies: [ALL] });
    const { profiles } = run.options;
    const sibling = sleeper(join(profiles, "profile-other", "crash-handler"));
    const parent = sleeper(join(profiles, "..", "crash-handler"));
    sleepers.push(sibling, parent);
    await cookieLogin({
      ...run.options,
      launch(command) {
        const browser = run.browser.launch(command);
        // A sibling whose name only starts with this profile's, then the helper on this profile.
        sleepers.push(sleeper(`${run.browser.profile()}x/crash-handler`));
        sleepers.push(sleeper(join(run.browser.profile(), "crash-handler")));
        return browser;
      },
    });
    const [prefixed, helper] = sleepers.slice(-2);
    await helper?.exited;
    expect(helper?.signalCode).toBe("SIGKILL");
    const others = [sibling, parent, ...(prefixed === undefined ? [] : [prefixed])];
    expect(await Promise.all(others.map(running))).toEqual([true, true, true]);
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
    const orphan = sleeper(join(profiles, "profile-stale", "crash-handler"));
    const kept = sleeper(join(profiles, "profile-in-use", "crash-handler"));
    sleepers.push(orphan, kept);

    await cookieLogin(run.options);
    expect((await readdir(profiles)).toSorted()).toEqual(["profile-in-use", "profile-starting"]);
    expect(existsSync(outside)).toBe(true);
    await orphan.exited;
    expect(orphan.signalCode).toBe("SIGKILL");
    expect(await running(kept)).toBe(true);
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
