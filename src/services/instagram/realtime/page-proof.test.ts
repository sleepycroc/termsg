import { describe, expect, test } from "bun:test";
import {
  OWNER,
  PAGE,
  slidePage,
  storedFixture,
  UNPROVEN_EDITS,
} from "../web/slide-fixtures.test-support.ts";
import { parsePageConfig, provenPage, storedPage } from "./page-config.ts";
import { htmlScripts } from "./page-parse.ts";

const TOKENS = { dtsg: "dtsg-qa", lsd: "lsd-qa" };
const PAGE_HTML = slidePage({ tokens: TOKENS, viewer: true });
const parse = (html: string) => parsePageConfig(htmlScripts(html), () => "random").config;
const proven = (html: string) => {
  const config = parse(html);
  return config === undefined ? undefined : provenPage(config, OWNER.id);
};

describe("the envelope fields of the inbox page", () => {
  test("each comes from its own source on the page", () => {
    expect(parse(PAGE_HTML)).toMatchObject({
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
    });
  });

  test("__user, jazoest and __comet_req come from __eqmc's u, not from the config entries", () => {
    const html = PAGE_HTML.replace(
      `__user=${PAGE.userId}&__comet_req=${PAGE.cometReq}&jazoest=${PAGE.jazoest}`,
      "__user=5&__comet_req=15&jazoest=2999",
    );
    expect(parse(html)).toMatchObject({
      eqmcUser: "5",
      userId: PAGE.userId,
      cometReq: "15",
      jazoest: "2999",
    });
  });

  test("__eqmc is read by its id, whatever its type; without it they are absent", () => {
    const untyped = PAGE_HTML.replace('type="application/json" id="__eqmc"', 'id="__eqmc"');
    expect(parse(untyped)?.eqmcUser).toBe(PAGE.userId);
    const without = PAGE_HTML.replace('id="__eqmc"', 'id="other"');
    expect(parse(without)).toMatchObject({
      eqmcUser: undefined,
      jazoest: undefined,
      cometReq: undefined,
    });
  });

  test("IG_USER_EIMU is the actor even when PolarisViewer's fbid is not NON_FACEBOOK_USER_ID", () => {
    const html = PAGE_HTML.replace(
      '"NON_FACEBOOK_USER_ID":"17841400000000111"',
      '"NON_FACEBOOK_USER_ID":"5"',
    );
    expect(parse(html)).toMatchObject({ actorEimu: PAGE.eimu, viewerEimu: undefined });
  });

  test("USER_ID falls back to ACCOUNT_ID", () => {
    const html = PAGE_HTML.replace(`"USER_ID":"${PAGE.userId}",`, "").replace(
      `"ACCOUNT_ID":"${PAGE.userId}"`,
      '"ACCOUNT_ID":"42"',
    );
    expect(parse(html)?.userId).toBe("42");
  });

  test.each([
    [1, "1"],
    [1.5, "1.5"],
    [1.3333333, "1.333"],
    [2.625, "2.625"],
  ])("dpr is SiteData.pr %p with at most 4 significant digits: %p", (pr, dpr) => {
    expect(parse(PAGE_HTML.replace(`"pr":${PAGE.pr}`, `"pr":${pr}`))?.dpr).toBe(dpr);
  });
});

describe("the proof that a page's tokens are the session's", () => {
  test("the logged-in page, with or without PolarisViewer, is proven", () => {
    expect(proven(PAGE_HTML)).toBeDefined();
    expect(proven(slidePage({ tokens: TOKENS, viewer: false }))).toBeDefined();
  });

  test.each(UNPROVEN_EDITS)("%s: unproven", (_, edit) => {
    expect(proven(edit(PAGE_HTML))).toBeUndefined();
  });

  test("ACCOUNT_ID 0 without a USER_ID: unproven", () => {
    const html = PAGE_HTML.replace(`"USER_ID":"${PAGE.userId}",`, "").replace(
      `"ACCOUNT_ID":"${PAGE.userId}"`,
      '"ACCOUNT_ID":"0"',
    );
    expect(proven(html)).toBeUndefined();
  });
});

describe("the stored page config", () => {
  const stored = storedFixture(TOKENS, 5);

  test("this version's proven config reads back as it was stored", () => {
    expect(storedPage(JSON.stringify(stored), OWNER.id)).toEqual(stored);
  });

  test.each([
    ["an older version", JSON.stringify({ ...stored, version: undefined })],
    ["another version", JSON.stringify({ ...stored, version: 1 })],
    ["a version 2 one", JSON.stringify({ ...stored, version: 2 })],
    ["an unproven one", JSON.stringify({ ...stored, eqmcUser: "0" })],
    ["one without capturedAt", JSON.stringify({ ...stored, capturedAt: "5" })],
    ["no JSON", "{"],
  ])("%s counts as none", (_, text) => {
    expect(storedPage(text, OWNER.id)).toBeUndefined();
  });

  test("one whose viewer is another ds_user_id counts as none", () => {
    expect(storedPage(JSON.stringify(stored), "999")).toBeUndefined();
  });
});
