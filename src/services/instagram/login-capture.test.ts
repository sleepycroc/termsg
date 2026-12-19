import { afterEach, describe, expect, test } from "bun:test";
import { INBOX_NOT_OPENED_TEXT, ONETAP_TEXT } from "./login-capture.ts";
import { CHALLENGE_TEXT, SUSPENDED_TEXT } from "./login-check.ts";
import {
  DEVICE,
  filledOf,
  HOME,
  INBOX,
  LOGIN,
  runLogin,
  stopLogin,
  TOKENS,
} from "./login.test-support.ts";
import { htmlScripts } from "./realtime/page-parse.ts";
import { slidePage } from "./web/slide-fixtures.test-support.ts";
import { CONSENT_TEXT, LOGIN_REDIRECT_TEXT, NO_TOKENS_TEXT } from "./web/verdicts.ts";

afterEach(stopLogin);

const DOCUMENT = slidePage({ tokens: TOKENS, viewer: true });
const page = (html: string | undefined, dom?: readonly string[]) => ({
  documents: { [INBOX]: dom === undefined ? { html } : { html, dom } },
});
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** From the home page: the capture opens the inbox on the first tick and reads it on the second. */
const FROM_HOME = [HOME, undefined];

describe("the login reads the inbox page in its own browser", () => {
  test("stores the page config, the whole instagram.com jar of that tick and the client hints", async () => {
    const run = await runLogin({ navigations: FROM_HOME });
    const filled = filledOf(run);

    expect(run.page.navigated).toEqual([INBOX]);
    expect(run.page.read).toEqual([INBOX]);
    expect(JSON.parse(filled["pageConfig"] ?? "")).toEqual({
      dtsg: "dtsg-qa",
      lsd: "lsd-qa",
      deviceId: "device-qa-1",
      webAppId: "936619743392459",
      username: "owner.ig",
      viewerEimu: "9111",
      appId: "936619743392459",
      viewerFbid: "17841400000000111",
      viewerId: "111",
      capturedAt: expect.any(Number),
    });
    expect(JSON.parse(filled["cookieJar"] ?? "")).toEqual({
      sessionid: "111%3Aabc",
      csrftoken: "csrf-1",
      ds_user_id: "111",
      ...DEVICE,
      wd: "800x600",
    });
    expect(JSON.parse(filled["clientHints"] ?? "")).toMatchObject({
      platform: "macOS",
      mobile: false,
    });
    // A complete page is the normal case: nothing about it reaches the log (the screen on connect).
    expect(run.logs.join("\n")).not.toContain("inbox page");
  });

  test("reads the received document even when its scripts left the DOM after load", async () => {
    const run = await runLogin({ navigations: FROM_HOME, page: page(DOCUMENT, []) });
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({ dtsg: "dtsg-qa" });
  });

  test("falls back to the DOM's JSON scripts when the resource cannot be read", async () => {
    const run = await runLogin({
      navigations: FROM_HOME,
      page: page(undefined, htmlScripts(slidePage({ tokens: TOKENS, viewer: false })).json),
    });
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({ lsd: "lsd-qa" });
    expect(run.logs.join("\n")).toContain("[source dom;");
  });

  test("a viewerless document still logs in, without viewer fields, and logs its fingerprint without secrets", async () => {
    const viewerless = slidePage({ tokens: TOKENS, viewer: false });
    const run = await runLogin({ navigations: FROM_HOME, page: page(viewerless) });
    const config = JSON.parse(filledOf(run)["pageConfig"] ?? "");
    expect(config).toMatchObject({ dtsg: "dtsg-qa" });
    expect(Object.keys(config)).not.toContain("viewerFbid");
    const logged = run.logs.join("\n");
    expect(logged).toContain("instagram login inbox page [source resource;");
    expect(logged).toContain(`; ${Buffer.byteLength(viewerless)} B;`);
    for (const secret of ["111%3Aabc", "csrf-1", "dtsg-qa", "lsd-qa"]) {
      expect(logged).not.toContain(secret);
    }
  });

  test("a browser without userAgentData stores no client hints", async () => {
    const run = await runLogin({ navigations: FROM_HOME, page: { hints: null } });
    expect(Object.keys(filledOf(run))).not.toContain("clientHints");
  });

  test("logs a HeadlessChrome user agent", async () => {
    const userAgent = "Mozilla/5.0 (Macintosh) HeadlessChrome/141.0.0.0 Safari/537.36";
    const run = await runLogin({ navigations: FROM_HOME, page: { userAgent } });
    expect(run.logs).toContain("instagram login: the browser reports a HeadlessChrome user agent");
  });
});

describe("the login's inbox capture fails with its own reason", () => {
  test("a document without tokens, with the fingerprint", async () => {
    const run = await runLogin({
      navigations: FROM_HOME,
      page: page(slidePage({ tokens: undefined, viewer: true })),
    });
    expect(run.error).toMatchObject({ kind: "unavailable" });
    expect(messageOf(run.error)).toStartWith(
      `${NO_TOKENS_TEXT} [source resource; HTTP -; path /direct/inbox/;`,
    );
  });

  test("a load that never finishes, after 30 ticks", async () => {
    const run = await runLogin({
      navigations: [HOME, ...Array.from({ length: 31 }, () => undefined)],
      page: { neverLoads: true },
    });
    expect(run.ticks).toBe(31);
    expect(messageOf(run.error)).toStartWith(`${INBOX_NOT_OPENED_TEXT} [source resource;`);
  });

  test.each([
    [
      "https://evil.example/direct/inbox/",
      "unavailable",
      "인스타가 다른 주소(evil.example)로 보냈어요",
    ],
    ["https://www.instagram.com/accounts/login/?next=x", "auth", LOGIN_REDIRECT_TEXT],
    ["https://www.instagram.com/accounts/suspended/", "auth", SUSPENDED_TEXT],
    ["https://www.instagram.com/privacy/consent/", "auth", CONSENT_TEXT],
    ["https://www.instagram.com/accounts/onetap/", "unavailable", ONETAP_TEXT],
  ])("a capture that lands on %s", async (landing, kind, message) => {
    const run = await runLogin({
      navigations: [...FROM_HOME, undefined],
      page: { redirects: { [INBOX]: landing } },
    });
    expect(run.error).toMatchObject({ kind, message });
  });

  test("/accounts/onetap/ opens the inbox once more", async () => {
    const run = await runLogin({
      navigations: [...FROM_HOME, undefined],
      page: { redirects: { [INBOX]: "https://www.instagram.com/accounts/onetap/" } },
    });
    expect(run.page.navigated).toEqual([INBOX, INBOX]);
  });

  test("a challenge shows the challenge text and keeps the window open", async () => {
    const challenge = "https://www.instagram.com/challenge/AbC/";
    const run = await runLogin({
      navigations: [...FROM_HOME, undefined],
      page: { redirects: { [INBOX]: challenge } },
    });
    expect(run.shown).toEqual([{ kind: "text", text: CHALLENGE_TEXT }]);
    expect(messageOf(run.error)).toBe("the login never finished");
    expect(run.fake.opened).toEqual([LOGIN, INBOX]);
  });
});
