import { afterEach, describe, expect, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { createInstagramService } from "../service.ts";
import { startWebSession, type WebSession } from "./session.test-support.ts";
import { PAGE, slidePage, storedFixture, UNPROVEN_EDITS } from "./slide-fixtures.test-support.ts";
import { GRAPHQL_PATH, PAGE_PATH } from "./slide-mock.test-support.ts";
import { PAGE_ACTOR_TEXT } from "./verdicts.ts";

let s: WebSession;

afterEach(async () => {
  await s.stop();
});

const paths = () => s.mock.requests.map((r) => `${r.target.host}${r.target.pathname}`);
const storedConfigs = () => s.saved.flatMap((update) => update["pageConfig"] ?? []);
const verifyWith = (pageConfig: string) =>
  createInstagramService(s.mock.options).verify({
    ...s.ctx,
    credentials: { ...s.ctx.credentials, pageConfig },
  });
const PRE_V2_CONFIG = JSON.stringify({
  dtsg: "dtsg-qa",
  lsd: "lsd-qa",
  deviceId: "device-qa-1",
  username: "owner.ig",
  capturedAt: 1,
});

describe("verify with the page config a browser login stored", () => {
  test("this version's config makes no page GET", async () => {
    s = await startWebSession();
    const pageConfig = JSON.stringify(storedFixture(s.slide.tokens, 1));

    expect(await verifyWith(pageConfig)).toEqual({ account: "owner.ig" });
    expect(paths()).toEqual([`www.instagram.com${GRAPHQL_PATH}`]);
  });

  test("an older version's config gets one fresh page load, saved once proven", async () => {
    s = await startWebSession();

    expect(await verifyWith(PRE_V2_CONFIG)).toEqual({ account: "owner.ig" });
    expect(paths()).toEqual([`www.instagram.com${PAGE_PATH}`, `www.instagram.com${GRAPHQL_PATH}`]);
    expect(storedConfigs().map((config) => JSON.parse(config))).toEqual([
      { ...storedFixture(s.slide.tokens, 0), capturedAt: expect.any(Number) },
    ]);
  });

  test("a version 2 config, without __dyn and __csr, gets one proven fresh load saved as version 3", async () => {
    s = await startWebSession();
    const { dyn: _dyn, csr: _csr, ...v2 } = { ...storedFixture(s.slide.tokens, 1), version: 2 };

    expect(await verifyWith(JSON.stringify(v2))).toEqual({ account: "owner.ig" });
    expect(paths()).toEqual([`www.instagram.com${PAGE_PATH}`, `www.instagram.com${GRAPHQL_PATH}`]);
    expect(storedConfigs().map((config) => JSON.parse(config))).toEqual([
      { ...storedFixture(s.slide.tokens, 0), version: 3, capturedAt: expect.any(Number) },
    ]);
    expect(s.mock.requestsTo(GRAPHQL_PATH)[0]?.form).toMatchObject({
      __dyn: PAGE.dyn,
      __csr: PAGE.csr,
    });
  });

  test("an older version's config whose fresh page is unproven is auth, without GraphQL", async () => {
    s = await startWebSession();
    const page = slidePage({ tokens: s.slide.tokens, viewer: true });
    const unproven = UNPROVEN_EDITS[0]?.[1](page) ?? page;
    s.mock.handle("GET", PAGE_PATH, () => new Response(unproven));

    const error = await rejection(verifyWith(PRE_V2_CONFIG));
    expect(error).toMatchObject({ kind: "auth" });
    expect(error instanceof Error ? error.message : "").toStartWith(
      `${PAGE_ACTOR_TEXT} [viewer other;`,
    );
    expect(s.mock.requestsTo(GRAPHQL_PATH)).toHaveLength(0);
    expect(storedConfigs()).toEqual([]);
  });
});
