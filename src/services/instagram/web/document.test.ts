import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Credentials } from "../../../core/adapter.ts";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { sessionCell, type SessionCell } from "../api.ts";
import { RATE_LIMITED_TEXT, SUSPENDED_TEXT } from "../login-check.ts";
import { COOKIES, startInstagramMock, type InstagramMock } from "../mock.test-support.ts";
import { igSession } from "../profile.ts";
import { loadDocument } from "./document-request.ts";
import { BROWSER_UA } from "./session.test-support.ts";
import { installSlideMock, PAGE_PATH, type SlideMock } from "./slide-mock.test-support.ts";
import {
  CLEARED_SESSION_TEXT,
  CONSENT_TEXT,
  LOGIN_REDIRECT_TEXT,
  TOO_MANY_HOPS_TEXT,
  VERIFY_CHALLENGE_TEXT,
} from "./verdicts.ts";

const PAGE = `https://www.instagram.com${PAGE_PATH}`;
const JAR = { ...COOKIES, mid: "mid-1", ig_nrcb: "1", ps_n: "1", wd: "1440x900" };

let mock: InstagramMock;
let slide: SlideMock;
let saved: Credentials[];
let cell: SessionCell;

beforeEach(() => {
  mock = startInstagramMock();
  slide = installSlideMock(mock, []);
  saved = [];
  const credentials = { ...COOKIES, userAgent: BROWSER_UA, cookieJar: JSON.stringify(JAR) };
  cell = sessionCell(igSession(credentials), (update) => saved.push(update));
});

afterEach(async () => {
  await mock.stop();
});

const load = () => loadDocument(PAGE, cell, mock.options.fetch, Date.now, () => "random");
const redirect = (location: string, ...cookies: string[]) => {
  const headers = new Headers({ location });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
};

describe("loading the inbox page like a browser", () => {
  test("is a navigation with the whole jar, and the mock then serves the viewer", async () => {
    const { config, fingerprint } = await load();

    const [request] = mock.requestsTo(PAGE_PATH);
    expect(request?.cookieNames).toEqual(Object.keys(JAR));
    expect(request?.headers.get("sec-fetch-mode")).toBe("navigate");
    expect(request?.headers.get("viewport-width")).toBe("1440");
    expect(request?.headers.has("x-csrftoken")).toBe(false);
    expect(config).toMatchObject({ dtsg: "dtsg-qa", viewerId: "111", username: "owner.ig" });
    expect(fingerprint).toMatchObject({ source: "http", status: 200, navigation: true });
  });

  test("follows a same-host redirect with the cookies it set, and saves the jar", async () => {
    const rur = '"NAO\\054111\\0542:bb"';
    let calls = 0;
    mock.handle("GET", PAGE_PATH, () => {
      calls += 1;
      return calls === 1
        ? redirect("/direct/inbox/?next=1", `rur=${rur}; Path=/; HttpOnly`)
        : new Response("<title>Instagram</title>");
    });
    await load();

    expect(mock.requestsTo(PAGE_PATH)[1]?.headers.get("cookie")).toContain(`rur=${rur}`);
    expect(saved).toEqual([
      {
        deviceCookies: JSON.stringify({ mid: "mid-1", rur }),
        cookieJar: JSON.stringify({ ...JAR, rur }),
      },
    ]);
  });

  test.each([
    ["/challenge/AbC/?next=x", VERIFY_CHALLENGE_TEXT],
    ["/auth_platform/codeentry/", VERIFY_CHALLENGE_TEXT],
    ["/accounts/scraping_warning/", VERIFY_CHALLENGE_TEXT],
    ["/accounts/update_risky_contactpoint/", VERIFY_CHALLENGE_TEXT],
    ["/checkpoint/1/", VERIFY_CHALLENGE_TEXT],
    ["/accounts/suspended/", SUSPENDED_TEXT],
    ["/accounts/disabled/", SUSPENDED_TEXT],
    ["/consent/", CONSENT_TEXT],
    ["/terms/unblock/", CONSENT_TEXT],
    ["/privacy/consent/lightswitch/", CONSENT_TEXT],
    ["/accounts/login/?next=%2Fdirect%2Finbox%2F", LOGIN_REDIRECT_TEXT],
    ["/login.php", LOGIN_REDIRECT_TEXT],
  ])("a redirect to %s is auth with its own text", async (location, message) => {
    mock.handle("GET", PAGE_PATH, () => redirect(location));
    expect(await rejection(load())).toMatchObject({ kind: "auth", message });
  });

  test.each([
    ["https://evil.example/direct/inbox/", "evil.example"],
    ["http://www.instagram.com/direct/inbox/", "www.instagram.com"],
    ["https://instagram.com.evil.example/", "instagram.com.evil.example"],
  ])("a redirect to %s stops there and sends it nothing", async (location, host) => {
    mock.handle("GET", PAGE_PATH, () => redirect(location));
    expect(await rejection(load())).toMatchObject({
      kind: "unavailable",
      message: `인스타가 다른 주소(${host})로 보냈어요`,
    });
    expect(mock.requests).toHaveLength(1);
  });

  test("more than 5 hops stop", async () => {
    mock.handle("GET", PAGE_PATH, () => redirect(PAGE_PATH));
    expect(await rejection(load())).toMatchObject({ message: TOO_MANY_HOPS_TEXT });
    expect(mock.requests).toHaveLength(6);
  });

  test.each([
    ["Max-Age=0", 'sessionid=""; Max-Age=0; Path=/'],
    ["a past Expires", "sessionid=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
  ])("a cleared sessionid (%s) ends the session and is never saved", async (_, cookie) => {
    mock.handle("GET", PAGE_PATH, () => redirect("/", cookie));
    expect(await rejection(load())).toMatchObject({ kind: "auth", message: CLEARED_SESSION_TEXT });
    expect(saved).toEqual([]);
  });

  test.each([
    [401, "auth", LOGIN_REDIRECT_TEXT],
    [429, "rate_limited", RATE_LIMITED_TEXT],
    [503, "network", "인스타 받은편지함이 HTTP 503로 답했어요"],
    [404, "unavailable", "인스타 받은편지함이 HTTP 404로 답했어요"],
  ])("HTTP %d is %s", async (status, kind, message) => {
    mock.handle("GET", PAGE_PATH, () => new Response("no", { status }));
    expect(await rejection(load())).toMatchObject({ kind, message });
  });

  test("a document without tokens reads no config and fingerprints it without a secret", async () => {
    slide.pageTokens = false;
    const { config, fingerprint } = await load();

    expect(config).toBeUndefined();
    expect(fingerprint).toEqual({
      source: "http",
      path: PAGE_PATH,
      status: 200,
      navigation: true,
      bytes: expect.any(Number),
      jsonScripts: 3,
      sjsScripts: 2,
      found: [
        "PolarisViewer",
        "CurrentUserInitialData",
        "IGDMqttWebDeviceID",
        "DGWWebConfig",
        "SiteData",
        "WebConnectionClassServerGuess",
        "__eqmc",
      ],
      title: "Instagram",
    });
  });
});
