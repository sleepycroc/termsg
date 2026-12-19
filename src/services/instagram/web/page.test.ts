import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { sessionCell } from "../api.ts";
import { COOKIES, startInstagramMock, type InstagramMock } from "../mock.test-support.ts";
import { igSession } from "../profile.ts";
import type { StoredPage } from "../realtime/page-config.ts";
import { pageHolder, STALE_TEXT } from "./page.ts";
import { BROWSER_UA } from "./session.test-support.ts";
import { slidePage } from "./slide-fixtures.test-support.ts";
import { installSlideMock, PAGE_PATH, type SlideMock } from "./slide-mock.test-support.ts";
import { LOGIN_REDIRECT_TEXT, NO_TOKENS_TEXT } from "./verdicts.ts";

const JAR = JSON.stringify({ ...COOKIES, ig_nrcb: "1" });
const START = Date.parse("2026-12-19T00:00:00Z");
const MINUTE = 60_000;
const HELD: StoredPage = {
  dtsg: "dtsg-held",
  lsd: "lsd-held",
  deviceId: "device-held",
  webAppId: "936619743392459",
  appId: "936619743392459",
  username: "owner.ig",
  viewerEimu: "9111",
  viewerFbid: "17841400000000111",
  viewerId: "111",
  capturedAt: START - 5 * MINUTE,
};

let mock: InstagramMock;
let slide: SlideMock;
let persisted: StoredPage[];
let logs: string[];
let now: number;
let fetchFails: boolean;

beforeEach(() => {
  mock = startInstagramMock();
  slide = installSlideMock(mock, []);
  persisted = [];
  logs = [];
  now = START;
  fetchFails = false;
});

afterEach(async () => {
  await mock.stop();
});

const holder = (stored?: StoredPage) =>
  pageHolder({
    url: `https://www.instagram.com${PAGE_PATH}`,
    cell: sessionCell(igSession({ ...COOKIES, userAgent: BROWSER_UA, cookieJar: JAR })),
    fetch: (request) =>
      fetchFails ? Promise.reject(new TypeError("socket hang up")) : mock.options.fetch(request),
    stored,
    persist: (page) => persisted.push(page),
    log: (line) => logs.push(line),
    now: () => now,
    randomId: () => "random",
  });
const pageGets = () => mock.requestsTo(PAGE_PATH).length;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "");

describe("the held page config", () => {
  test("the stored config comes first, without a page GET", async () => {
    expect(await holder(HELD).current()).toBe(HELD);
    expect(pageGets()).toBe(0);
  });

  test("an old credential's first load goes over HTTP, is persisted, and a complete page logs nothing", async () => {
    const pages = holder();
    const page = await pages.current();
    await pages.current();

    expect(page).toMatchObject({ dtsg: "dtsg-qa", viewerId: "111", capturedAt: START });
    expect(persisted).toEqual([page]);
    expect(pageGets()).toBe(1);
    expect(logs).toEqual([]);
  });

  test("a page without the viewer is logged with its fingerprint and without secrets", async () => {
    slide.pageViewer = false;
    await holder().current();

    expect(logs).toHaveLength(1);
    expect(logs[0]).toStartWith("instagram inbox page [source http; HTTP 200;");
    const bytes = Buffer.byteLength(slidePage({ tokens: slide.tokens, viewer: false }));
    expect(logs[0]).toContain(`; ${bytes} B;`);
    for (const secret of [...Object.values(COOKIES), "dtsg-qa", "lsd-qa"]) {
      expect(logs[0]).not.toContain(secret);
    }
  });

  test("a viewerless reload takes the new tokens and keeps the held viewer fields", async () => {
    slide.pageViewer = false;
    slide.tokens = { dtsg: "dtsg-2", lsd: "lsd-2" };
    const page = await holder(HELD).reload();

    expect(persisted).toEqual([page]);
    expect(page).toEqual({
      ...HELD,
      dtsg: "dtsg-2",
      lsd: "lsd-2",
      deviceId: "device-qa-1",
      capturedAt: START,
    });
  });

  test("concurrent reloads share one page request", async () => {
    const pages = holder(HELD);
    const [a, b] = await Promise.all([pages.reload(), pages.reload()]);

    expect(a).toBe(b);
    expect(pageGets()).toBe(1);
  });
});

describe("a reload that fails", () => {
  test("passes a redirect's own error through unchanged", async () => {
    mock.handle(
      "GET",
      PAGE_PATH,
      () => new Response(null, { status: 302, headers: { location: "/accounts/login/" } }),
    );
    expect(await rejection(holder(HELD).reload())).toMatchObject({
      kind: "auth",
      message: LOGIN_REDIRECT_TEXT,
    });
  });

  test("passes a network error through unchanged", async () => {
    fetchFails = true;
    expect(await rejection(holder(HELD).reload())).toMatchObject({ kind: "network" });
  });

  test("without tokens is the stale-token error with the fingerprint and the config's age", async () => {
    slide.pageTokens = false;
    const error = await rejection(holder(HELD).reload());

    expect(error).toMatchObject({ kind: "unavailable" });
    expect(messageOf(error)).toStartWith(`${STALE_TEXT} [source http; HTTP 200;`);
    expect(messageOf(error)).toEndWith("; config age 5 min]");
  });

  test("blocks the next reload for 1 minute, then 2, and keeps the held config meanwhile", async () => {
    slide.pageTokens = false;
    const pages = holder(HELD);
    await rejection(pages.reload());

    now += MINUTE - 1;
    expect(messageOf(await rejection(pages.reload()))).toStartWith(STALE_TEXT);
    expect(await pages.current()).toBe(HELD);
    expect(pageGets()).toBe(1);

    now += 1;
    await rejection(pages.reload());
    expect(pageGets()).toBe(2);
    now += 2 * MINUTE - 1;
    await rejection(pages.reload());
    expect(pageGets()).toBe(2);

    now += 1;
    slide.pageTokens = true;
    expect(await pages.reload()).toMatchObject({ dtsg: "dtsg-qa", viewerFbid: HELD.viewerFbid });
    expect(pageGets()).toBe(3);
  });
});

describe("a first load that fails", () => {
  test("without tokens is the missing-token error, and the backoff repeats it without a GET", async () => {
    slide.pageTokens = false;
    const pages = holder();
    const first = await rejection(pages.current());

    expect(messageOf(first)).toStartWith(`${NO_TOKENS_TEXT} [source http;`);
    expect(await rejection(pages.current())).toBe(first);
    expect(pageGets()).toBe(1);

    now += MINUTE;
    slide.pageTokens = true;
    expect(await pages.current()).toMatchObject({ dtsg: "dtsg-qa" });
    expect(pageGets()).toBe(2);
  });
});
