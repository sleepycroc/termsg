import { afterEach, describe, expect, test } from "bun:test";
import { PAGE_COOKIE, PAGE_HINTS, PAGE_LANGUAGE, PAGE_SENT } from "./fake-page.test-support.ts";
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
import { startWebSession, type WebSession } from "./web/session.test-support.ts";
import { PAGE, slidePage, UNPROVEN_EDITS } from "./web/slide-fixtures.test-support.ts";
import { GRAPHQL_PATH, PAGE_PATH } from "./web/slide-mock.test-support.ts";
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

  test("stores the accept of the read document's first GraphQL fetch, and never a cookie", async () => {
    const sends = [["POST", "/api/graphql", "__dyn=d"] as const];
    const sent = { navigationAccept: "text/html,image/jxl", fetchAccept: "application/json" };
    const run = await runLogin({
      navigations: FROM_HOME,
      page: { documents: { [INBOX]: { html: DOCUMENT, sends } }, sent },
    });
    const filled = filledOf(run);

    expect(JSON.parse(filled["headerValues"] ?? "")).toEqual({
      navigationAccept: sent.navigationAccept,
      fetchAccept: sent.fetchAccept,
      acceptLanguage: PAGE_LANGUAGE,
    });
    for (const key of ["headerValues", "clientHints"]) {
      expect(filled[key]).not.toContain(PAGE_COOKIE);
      expect(filled[key]).not.toContain("csrf-1");
    }
  });

  test("reads the hints on a later tick once the page is HTTPS on the login's origin, not on about:blank", async () => {
    // The first tick still shows about:blank, which has no userAgentData; the second the login page.
    const run = await runLogin({ navigations: [undefined, LOGIN, HOME, undefined] });
    expect(JSON.parse(filledOf(run)["clientHints"] ?? "")).toEqual(PAGE_HINTS);
  });

  test("the inbox check and the session's later requests send the same client hints and values", async () => {
    const run = await runLogin({ navigations: FROM_HOME });
    const filled = filledOf(run);
    const check = run.fetched[0]?.headers;
    let session: WebSession | undefined;
    try {
      session = await startWebSession(undefined, {
        clientHints: filled["clientHints"] ?? "",
        headerValues: filled["headerValues"] ?? "",
      });
      await session.adapter().listChats();
      const [load] = session.mock.requestsTo(PAGE_PATH);
      const [graphql] = session.mock.requestsTo(GRAPHQL_PATH);
      const names = ["sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "accept-language"];
      for (const name of [...names, "sec-ch-prefers-color-scheme", "dpr"]) {
        expect([name, load?.headers.get(name)]).toEqual([name, check?.get(name)]);
        expect([name, graphql?.headers.get(name)]).toEqual([name, check?.get(name)]);
      }
      expect(load?.headers.get("accept")).toBe(check?.get("accept"));
      expect(check?.get("sec-ch-ua")).toBe('"Chromium";v="141", "Not?A_Brand";v="8"');
      expect(check?.get("accept")).toBe(PAGE_SENT.navigationAccept);
      expect(check?.get("accept-language")).toBe(PAGE_LANGUAGE);
      expect(graphql?.headers.get("x-ig-max-touch-points")).toBe("0");
    } finally {
      await session?.stop();
    }
  });
});

describe("the login's client hints (#97 R1, R3)", () => {
  test("a browser that never gives userAgentData on an HTTPS page fails the login before the inbox check", async () => {
    const run = await runLogin({ navigations: FROM_HOME, page: { hints: null } });
    expect(run.error).toMatchObject({
      kind: "unavailable",
      message: "브라우저에서 크롬 정보를 읽지 못했어요. /연결 인스타 를 다시 해 주세요",
    });
    expect(run.fetched).toEqual([]);
  });

  test("hints without the page traits count as unread", async () => {
    const { maxTouchPoints: _touch, ...partial } = PAGE_HINTS;
    const run = await runLogin({ navigations: FROM_HOME, page: { hints: partial } });
    expect(run.error).toMatchObject({ kind: "unavailable" });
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
      expect(run.error).toMatchObject({ kind: "auth", message: PAGE_ACTOR_TEXT });
      expect(run.filled).toBeUndefined();
    },
  );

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
