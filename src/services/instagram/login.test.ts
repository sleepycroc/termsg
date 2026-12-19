import { afterEach, describe, expect, test } from "bun:test";
import { FAKE_USER_AGENT } from "../../auth/cookie-login.test-support.ts";
import { NO_STEPS } from "../../config/fixtures.test-support.ts";
import { CHALLENGE_TEXT } from "./login-check.ts";
import { DECLINE_COOKIES_SCRIPT } from "./login-page.ts";
import { DEVICE, filledOf, HOME, INBOX, LOGIN, runLogin, stopLogin } from "./login.test-support.ts";

afterEach(stopLogin);

describe("the Instagram browser login", () => {
  test("cookies alone do not finish it; a logged-in main-frame URL with them does", async () => {
    const run = await runLogin({
      navigations: [undefined, LOGIN, { url: INBOX, parentId: "main" }, INBOX, undefined],
    });
    const filled = filledOf(run);

    expect(run.ticks).toBe(5);
    expect(run.fake.cookieCalls()).toBe(5);
    expect(run.fetched.map((request) => [request.url, request.redirect])).toEqual([
      [INBOX, "manual"],
    ]);
    expect(run.fetched[0]?.headers.get("user-agent")).toBe(NO_STEPS.userAgent);
    expect(run.fetched[0]?.headers.get("cookie")).toContain(
      "sessionid=111%3Aabc; csrftoken=csrf-1",
    );
    expect(filled).toMatchObject({
      sessionid: "111%3Aabc",
      csrftoken: "csrf-1",
      ds_user_id: "111",
      deviceCookies: JSON.stringify(DEVICE),
      userAgent: FAKE_USER_AGENT,
    });
    expect(run.fake.opened).toEqual([LOGIN]);
  });

  test("declines the cookie banner and asks for the desktop layout before the page loads", async () => {
    const { fake } = await runLogin({ navigations: [INBOX, undefined] });

    expect(fake.scripts).toEqual([DECLINE_COOKIES_SCRIPT]);
    const before = (method: string) =>
      fake.methods.indexOf(method) !== -1 &&
      fake.methods.indexOf(method) < fake.methods.indexOf("Page.navigate");
    expect(before("Page.addScriptToEvaluateOnNewDocument")).toBe(true);
    expect(before("Page.enable")).toBe(true);
    expect(before("Emulation.setDeviceMetricsOverride")).toBe(true);
  });

  test("a second login preloads mid, ig_did and datr from the jar the first one stored", async () => {
    const first = await runLogin({ navigations: [INBOX, undefined] });
    expect(first.fake.methods).not.toContain("Storage.setCookies");

    const second = await runLogin({ navigations: [INBOX, undefined], previous: filledOf(first) });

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
      navigations: [INBOX, undefined, challenge, undefined, HOME, undefined],
      replies: [
        new Response(null, {
          status: 302,
          headers: { location: "/challenge/AbC/?next=%2Fdirect%2Finbox%2F" },
        }),
      ],
    });

    expect(run.fake.opened).toEqual([LOGIN, challenge, INBOX]);
    expect(run.shown).toEqual([{ kind: "text", text: CHALLENGE_TEXT }]);
    expect(run.fetched).toHaveLength(2);
    expect(run.ticks).toBe(6);
    expect(filledOf(run)["sessionid"]).toBe("111%3Aabc");
  });
});
