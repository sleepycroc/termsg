import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeBrowser, type FakeBrowser } from "../../auth/cookie-login.test-support.ts";
import { NO_STEPS } from "../../config/fixtures.test-support.ts";
import type { LoginContext } from "../../core/adapter.ts";
import { DEFAULT_INSTAGRAM_OPTIONS } from "./adapter.ts";
import { createInstagramService, INSTAGRAM_LOGIN } from "./service.ts";

const BROWSER = "/Applications/Fake.app/Contents/MacOS/Fake";

let browser: FakeBrowser | undefined;
let stateDir = "";
afterEach(async () => {
  await browser?.stop();
  browser = undefined;
  if (stateDir !== "") await rm(stateDir, { recursive: true, force: true });
  stateDir = "";
});

function loginContext(waited: (string | undefined)[]): LoginContext {
  return {
    ...NO_STEPS,
    credentials: {},
    stateDir,
    oauth: {},
    log: () => {},
    saveCredentials: async () => {},
    signal: new AbortController().signal,
    browserPath: BROWSER,
    openUrl: async () => {},
    waiting: (url) => waited.push(url),
  };
}

describe("the Instagram browser login", () => {
  test("is one method, 브라우저, always offered, filling the three cookies", () => {
    const logins = createInstagramService().logins ?? [];
    expect(logins.map((method) => method.label)).toEqual(["브라우저"]);
    const [login] = logins;
    expect(login?.fills).toEqual(["sessionid", "csrftoken", "ds_user_id"]);
    expect(login?.skips).toEqual([]);
    expect(login?.available({})).toBe(true);
    expect(login?.provider({})).toBeUndefined();
  });

  test("opens the login page in browserPath and returns that session's instagram.com cookies", async () => {
    browser = fakeBrowser({
      cookies: [
        [
          { name: "sessionid", value: "111%3Aabc", domain: ".instagram.com" },
          { name: "csrftoken", value: "csrf-1", domain: ".instagram.com" },
          { name: "ds_user_id", value: "111", domain: ".instagram.com" },
          { name: "sessionid", value: "other", domain: ".facebook.com" },
        ],
      ],
    });
    const service = createInstagramService(DEFAULT_INSTAGRAM_OPTIONS, {
      ...INSTAGRAM_LOGIN,
      launch: browser.launch,
      tick: async () => {},
    });
    stateDir = await mkdtemp(join(tmpdir(), "termsg-ig-login-"));
    const waited: (string | undefined)[] = [];
    const filled = await service.logins?.[0]?.run(loginContext(waited));

    expect(filled).toEqual({ sessionid: "111%3Aabc", csrftoken: "csrf-1", ds_user_id: "111" });
    expect(waited).toEqual([undefined]);
    const command = browser.commands[0] ?? [];
    expect(command[0]).toBe(BROWSER);
    expect(browser.opened).toEqual(["https://www.instagram.com/accounts/login/"]);
    expect(browser.profile().startsWith(join(stateDir, "login-profiles", "profile-"))).toBe(true);
  });
});
