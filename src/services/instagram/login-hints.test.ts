import { afterEach, describe, expect, test } from "bun:test";
import { PAGE_COOKIE, PAGE_HINTS, PAGE_LANGUAGE, PAGE_SENT } from "./fake-page.test-support.ts";
import { filledOf, HOME, INBOX, LOGIN, runLogin, stopLogin, TOKENS } from "./login.test-support.ts";
import { startWebSession, type WebSession } from "./web/session.test-support.ts";
import { slidePage } from "./web/slide-fixtures.test-support.ts";
import { GRAPHQL_PATH, PAGE_PATH } from "./web/slide-mock.test-support.ts";

afterEach(stopLogin);

const DOCUMENT = slidePage({ tokens: TOKENS, viewer: true });
/** From the home page: the capture opens the inbox on the first tick and reads it on the second. */
const FROM_HOME = [HOME, undefined];
const BROWSER_INFO_TEXT = "브라우저에서 크롬 정보를 읽지 못했어요. /연결 인스타 를 다시 해 주세요";
const OTHER_HINTS = { ...PAGE_HINTS, brands: [{ brand: "Other", version: "1" }] };

describe("the login's header values (#97 R2)", () => {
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
      expect(graphql?.headers.get("viewport-width")).toBe(String(PAGE_HINTS.innerWidth));
    } finally {
      await session?.stop();
    }
  });
});

describe("the login's client hints (#97 R1, R3, R8)", () => {
  test("reads the hints on a later tick once the page is HTTPS on the login's origin, not on about:blank", async () => {
    // The first tick still shows about:blank, which has no userAgentData; the second the login page.
    const run = await runLogin({ navigations: [undefined, LOGIN, HOME, undefined] });
    expect(JSON.parse(filledOf(run)["clientHints"] ?? "")).toEqual(PAGE_HINTS);
  });

  test("never reads them on a plain http page or another origin, even when those answer", async () => {
    const insecure = LOGIN.replace("https:", "http:");
    const other = "https://login.example/accounts/login/";
    const run = await runLogin({
      navigations: [insecure, other, LOGIN, HOME, undefined],
      page: { hintsAt: { [insecure]: OTHER_HINTS, [other]: OTHER_HINTS } },
    });
    expect(JSON.parse(filledOf(run)["clientHints"] ?? "")).toEqual(PAGE_HINTS);
  });

  test("a read whose CDP call is rejected is tried again on the next tick, and the login goes on", async () => {
    const run = await runLogin({
      navigations: [LOGIN, HOME, undefined],
      page: { hintsRejectOnce: true },
    });
    expect(JSON.parse(filledOf(run)["clientHints"] ?? "")).toEqual(PAGE_HINTS);
  });

  test("a browser that never gives userAgentData on an HTTPS page fails the login before the inbox check", async () => {
    const run = await runLogin({ navigations: FROM_HOME, page: { hints: null } });
    expect(run.error).toMatchObject({ kind: "unavailable", message: BROWSER_INFO_TEXT });
    expect(run.fetched).toEqual([]);
  });

  test("a read still rejected when the inbox check is due fails the login with the same text", async () => {
    const run = await runLogin({ navigations: FROM_HOME, page: { hintsRejectOnce: true } });
    expect(run.error).toMatchObject({ kind: "unavailable", message: BROWSER_INFO_TEXT });
  });

  test("hints without the page traits count as unread", async () => {
    const { innerWidth: _width, ...partial } = PAGE_HINTS;
    const run = await runLogin({ navigations: FROM_HOME, page: { hints: partial } });
    expect(run.error).toMatchObject({ kind: "unavailable" });
  });
});
