import { afterEach, describe, expect, test } from "bun:test";
import { PAGE_HINTS, PAGE_LANGUAGE, PAGE_SENT } from "./fake-page.test-support.ts";
import { INBOX_NOT_OPENED_TEXT, ONETAP_TEXT } from "./login-capture.ts";
import { CHALLENGE_TEXT, SUSPENDED_TEXT } from "./login-check.ts";
import {
  COOKIES,
  DEVICE,
  filledOf,
  HOME,
  INBOX,
  LOGIN,
  runLogin,
  stopLogin,
  TOKENS,
} from "./login.test-support.ts";
import { htmlScripts, type PageScripts } from "./realtime/page-parse.ts";
import {
  LIVE_EIMU,
  liveShape,
  PAGE,
  slidePage,
  UNPROVEN_EDITS,
} from "./web/slide-fixtures.test-support.ts";
import {
  CONSENT_TEXT,
  LOGIN_REDIRECT_TEXT,
  NO_TOKENS_TEXT,
  PAGE_ACTOR_TEXT,
} from "./web/verdicts.ts";

afterEach(stopLogin);

const DOCUMENT = slidePage({ tokens: TOKENS, viewer: true });
const page = (html: string | undefined, dom?: Pick<PageScripts, "json" | "eqmc">) => ({
  documents: {
    [INBOX]:
      dom === undefined
        ? { html }
        : { html, dom: dom.json, ...(dom.eqmc === undefined ? {} : { eqmc: dom.eqmc }) },
  },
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
      actorEimu: PAGE.eimu,
      userId: PAGE.userId,
      eqmcUser: PAGE.userId,
      jazoest: PAGE.jazoest,
      cometReq: PAGE.cometReq,
      hasteSession: PAGE.hasteSession,
      dpr: "2",
      spinR: String(PAGE.spinR),
      spinB: PAGE.spinB,
      spinT: String(PAGE.spinT),
      hsi: PAGE.hsi,
      connectionClass: PAGE.connectionClass,
      dyn: PAGE.dyn,
      csr: PAGE.csr,
      version: 3,
      capturedAt: expect.any(Number),
    });
    expect(JSON.parse(filled["cookieJar"] ?? "")).toEqual({
      sessionid: "111%3Aabc",
      csrftoken: "csrf-1",
      ds_user_id: "111",
      ...DEVICE,
      wd: "800x600",
    });
    expect(JSON.parse(filled["clientHints"] ?? "")).toEqual(PAGE_HINTS);
    expect(JSON.parse(filled["headerValues"] ?? "")).toEqual({
      navigationAccept: PAGE_SENT.navigationAccept,
      acceptLanguage: PAGE_LANGUAGE,
    });
    // During a connect the log is the owner's screen: a successful capture leaves it empty.
    expect(run.logs).toEqual([]);
  });

  test("reads the received document even when its scripts left the DOM after load", async () => {
    const run = await runLogin({
      navigations: FROM_HOME,
      page: page(DOCUMENT, { json: [], eqmc: undefined }),
    });
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({ dtsg: "dtsg-qa" });
  });

  test("falls back to the DOM's JSON scripts when the resource cannot be read", async () => {
    const run = await runLogin({
      navigations: FROM_HOME,
      page: page(undefined, htmlScripts(slidePage({ tokens: TOKENS, viewer: false }))),
    });
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({
      lsd: "lsd-qa",
      eqmcUser: PAGE.userId,
    });
  });

  test("a viewerless document still logs in, without viewer fields", async () => {
    const run = await runLogin({
      navigations: FROM_HOME,
      page: page(slidePage({ tokens: TOKENS, viewer: false })),
    });
    const config = JSON.parse(filledOf(run)["pageConfig"] ?? "");
    expect(config).toMatchObject({ dtsg: "dtsg-qa" });
    expect(Object.keys(config)).not.toContain("viewerFbid");
    expect(run.logs).toEqual([]);
  });

  test("reads the received resource first, even when the DOM's scripts hold other tokens", async () => {
    const dom = htmlScripts(
      slidePage({ tokens: { dtsg: "dtsg-dom", lsd: "lsd-dom" }, viewer: true }),
    );
    const run = await runLogin({ navigations: FROM_HOME, page: page(DOCUMENT, dom) });
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({
      dtsg: "dtsg-qa",
      lsd: "lsd-qa",
    });
  });

  test("stores the jar of the tick that read the page, not of the tick that opened it", async () => {
    const rotated = '"NAO\\054111\\0542:bb"';
    const later = COOKIES.map((cookie) =>
      cookie.name === "rur" ? { ...cookie, value: rotated } : cookie,
    );
    const run = await runLogin({ navigations: FROM_HOME, cookies: [COOKIES, later] });
    expect(JSON.parse(filledOf(run)["cookieJar"] ?? "")["rur"]).toBe(rotated);
  });

  test("ignores the previous document's load event and reads the navigated page", async () => {
    const run = await runLogin({
      navigations: [...FROM_HOME, undefined],
      page: { staleLoad: true },
    });
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({ dtsg: "dtsg-qa" });
    expect(run.page.read).toEqual([INBOX]);
  });
});

describe("the login's inbox capture fails with its own reason", () => {
  test("a document without tokens, with the fingerprint and no secret", async () => {
    const tokenless = slidePage({ tokens: undefined, viewer: true });
    const run = await runLogin({ navigations: FROM_HOME, page: page(tokenless) });
    expect(run.error).toMatchObject({ kind: "unavailable" });
    const message = messageOf(run.error);
    expect(message).toStartWith(`${NO_TOKENS_TEXT} [source resource; HTTP -; path /direct/inbox/;`);
    expect(message).toContain(`; ${Buffer.byteLength(tokenless)} B;`);
    for (const secret of ["111%3Aabc", "csrf-1", ...Object.values(DEVICE)]) {
      expect(message).not.toContain(secret);
    }
  });

  test("a DOM without tokens, after the resource could not be read, names the DOM", async () => {
    const tokenless = htmlScripts(slidePage({ tokens: undefined, viewer: true }));
    const run = await runLogin({ navigations: FROM_HOME, page: page(undefined, tokenless) });
    expect(messageOf(run.error)).toStartWith(`${NO_TOKENS_TEXT} [source dom;`);
  });

  test.each(UNPROVEN_EDITS)(
    "a page whose actor is unproven (%s) is auth; nothing is stored",
    async (_, edit) => {
      const run = await runLogin({ navigations: FROM_HOME, page: page(edit(DOCUMENT)) });
      expect(run.error).toMatchObject({ kind: "auth" });
      const message = messageOf(run.error);
      expect(message).toStartWith(`${PAGE_ACTOR_TEXT} [viewer `);
      expect(message).toContain("] [source resource; HTTP -; path /direct/inbox/;");
      for (const secret of ["111%3Aabc", "csrf-1", TOKENS.dtsg, PAGE.eimu, PAGE.userId]) {
        expect(message).not.toContain(secret);
      }
      expect(run.filled).toBeUndefined();
    },
  );

  test("the page as instagram.com serves it (USER_ID 0, __user 0, unquoted EIMU) logs in", async () => {
    const run = await runLogin({ navigations: FROM_HOME, page: page(liveShape(DOCUMENT)) });
    expect(run.error).toBeUndefined();
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({
      actorEimu: LIVE_EIMU,
      userId: "0",
      eqmcUser: "0",
      viewerId: "111",
    });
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
