import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { sessionCell } from "../api.ts";
import { COOKIES, startInstagramMock, type InstagramMock } from "../mock.test-support.ts";
import { igSession } from "../profile.ts";
import type { StoredPage } from "../realtime/page-config.ts";
import { pageHolder, STALE_TEXT } from "./page.ts";
import { BROWSER_UA } from "./session.test-support.ts";
import {
  LIVE_EIMU,
  liveShape,
  PAGE,
  slidePage,
  storedFixture,
  UNPROVEN_EDITS,
} from "./slide-fixtures.test-support.ts";
import { installSlideMock, PAGE_PATH, type SlideMock } from "./slide-mock.test-support.ts";
import { LOGIN_REDIRECT_TEXT, NO_TOKENS_TEXT, PAGE_ACTOR_TEXT } from "./verdicts.ts";

const JAR = JSON.stringify({ ...COOKIES, ig_nrcb: "1" });
const START = Date.parse("2026-12-19T00:00:00Z");
const MINUTE = 60_000;
const HELD: StoredPage = {
  ...storedFixture({ dtsg: "dtsg-held", lsd: "lsd-held" }, START - 5 * MINUTE),
  deviceId: "device-held",
};

let mock: InstagramMock;
let slide: SlideMock;
let persisted: StoredPage[];
let now: number;
let fetchFails: boolean;

beforeEach(() => {
  mock = startInstagramMock();
  slide = installSlideMock(mock, []);
  persisted = [];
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
      fetchFails ? Promise.reject(new TypeError("socket hang up")) : mock.fetch(request),
    stored,
    persist: (page) => persisted.push(page),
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

  test("an old credential's first load goes over HTTP and is persisted", async () => {
    const pages = holder();
    const page = await pages.current();
    await pages.current();

    expect(page).toMatchObject({ dtsg: "dtsg-qa", viewerId: "111", capturedAt: START });
    expect(persisted).toEqual([page]);
    expect(pageGets()).toBe(1);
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
      dyn: PAGE.dynViewerless,
      capturedAt: START,
    });
  });

  test("a reload drops the login's dynEqual and csrEqual, which described the login's page", async () => {
    const page = await holder({ ...HELD, dynEqual: true, csrEqual: false }).reload();

    expect(Object.keys(page)).not.toContain("dynEqual");
    expect(Object.keys(page)).not.toContain("csrEqual");
    expect(page).toMatchObject({ dyn: PAGE.dyn, csr: PAGE.csr });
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

  test("without tokens is the stale-token error with the fingerprint, the config's age and no secret", async () => {
    slide.pageTokens = false;
    const error = await rejection(holder(HELD).reload());

    expect(error).toMatchObject({ kind: "unavailable" });
    const message = messageOf(error);
    expect(message).toStartWith(`${STALE_TEXT} [source http; HTTP 200;`);
    expect(message).toEndWith("; config age 5 min]");
    const bytes = Buffer.byteLength(slidePage({ tokens: undefined, viewer: true }));
    expect(message).toContain(`; ${bytes} B;`);
    for (const secret of [...Object.values(COOKIES), HELD.dtsg, HELD.lsd]) {
      expect(message).not.toContain(secret);
    }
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

describe("a page whose actor is unproven", () => {
  const serve = (edit: (html: string) => string) =>
    mock.handle(
      "GET",
      PAGE_PATH,
      () => new Response(edit(slidePage({ tokens: slide.tokens, viewer: true }))),
    );

  test.each(UNPROVEN_EDITS)(
    "(%s) fails a first load as auth and persists nothing",
    async (_, edit) => {
      serve(edit);
      const error = await rejection(holder().current());
      expect(error).toMatchObject({ kind: "auth" });
      expect(messageOf(error)).toStartWith(`${PAGE_ACTOR_TEXT} [viewer `);
      expect(messageOf(error)).toContain("] [source http; HTTP 200;");
      expect(persisted).toEqual([]);
    },
  );

  test("on a reload keeps the held config and is the stale-token error", async () => {
    serve(UNPROVEN_EDITS[0]?.[1] ?? ((html) => html));
    const pages = holder(HELD);

    expect(messageOf(await rejection(pages.reload()))).toStartWith(STALE_TEXT);
    expect(await pages.current()).toBe(HELD);
    expect(persisted).toEqual([]);
  });

  test("the page as instagram.com serves it (USER_ID 0, __user 0, unquoted EIMU) is a first load", async () => {
    serve(liveShape);
    const page = await holder().current();
    expect(page).toMatchObject({ actorEimu: LIVE_EIMU, userId: "0", eqmcUser: "0" });
    expect(persisted).toEqual([page]);
  });

  test("a viewerless page is proven by its actor ids alone", async () => {
    slide.pageViewer = false;
    expect(await holder().current()).toMatchObject({ viewerId: undefined, version: 3 });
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
