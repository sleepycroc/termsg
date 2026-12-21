import { afterEach, describe, expect, test } from "bun:test";
import { chatId } from "../../../core/types.ts";
import { createInstagramAdapter } from "../adapter.ts";
import { COOKIES } from "../mock.test-support.ts";
import { envelope, webSessionId } from "./envelope.ts";
import { BOB_THREAD, startWebSession, WEB_HINTS, type WebSession } from "./session.test-support.ts";
import { NOT_LOGGED_IN } from "./slide-envelope.test-support.ts";
import { parsePageConfig } from "../realtime/page-config.ts";
import { htmlScripts } from "../realtime/page-parse.ts";
import {
  LIVE_EIMU,
  liveShape,
  PAGE,
  slidePage,
  storedFixture,
} from "./slide-fixtures.test-support.ts";
import { GRAPHQL_PATH } from "./slide-mock.test-support.ts";

const TOKENS = { dtsg: "dtsg-qa", lsd: "lsd-qa" };
const S_FORMAT = /^[0-9a-z]{6}:[0-9a-z]{6}:[0-9a-z]{6}$/;

describe("the GraphQL form of a browser login's session", () => {
  let s: WebSession;
  afterEach(async () => {
    await s.stop();
  });
  const forms = () => s.mock.requestsTo(GRAPHQL_PATH).map((r) => r.form);

  test("sends every envelope field from its page source, and av and __user never as ds_user_id", async () => {
    s = await startWebSession();
    await s.adapter().listChats();

    const [form] = forms();
    expect(form).toEqual({
      av: PAGE.eimu,
      __user: PAGE.userId,
      __a: "1",
      __req: "2",
      __hs: PAGE.hasteSession,
      dpr: "2",
      __ccg: PAGE.connectionClass,
      __rev: String(PAGE.spinR),
      __s: expect.stringMatching(S_FORMAT),
      __hsi: PAGE.hsi,
      __dyn: PAGE.dyn,
      __csr: PAGE.csr,
      __comet_req: PAGE.cometReq,
      fb_dtsg: TOKENS.dtsg,
      jazoest: PAGE.jazoest,
      lsd: TOKENS.lsd,
      __spin_r: String(PAGE.spinR),
      __spin_b: PAGE.spinB,
      __spin_t: String(PAGE.spinT),
      __d: "www",
      fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: "PolarisDirectInboxQuery",
      variables: expect.any(String),
      server_timestamps: "true",
      doc_id: "27262915580045003",
    });
    expect(Object.values(form ?? {})).not.toContain(COOKIES.ds_user_id);
    expect(s.slide.contract).toEqual([]);
  });

  test("counts __req per page in base 36 and keeps one __s for the page", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    for (let n = 0; n < 5; n += 1) await adapter.listChats();
    await adapter.fetchMessages(chatId(BOB_THREAD), { limit: 20 });

    expect(forms().map((form) => form["__req"])).toEqual(["2", "3", "4", "5", "6", "7"]);
    expect(new Set(forms().map((form) => form["__s"])).size).toBe(1);
  });

  test("a 1357004 reload starts __req and __s again on the new page", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    await adapter.listChats();
    s.slide.tokens = { dtsg: "dtsg-2", lsd: "lsd-2" };
    await adapter.listChats();

    const [first, , stale, retry] = forms();
    expect([first, stale, retry].map((form) => form?.["__req"])).toEqual(["2", "4", "2"]);
    expect(retry?.["__s"]).not.toBe(first?.["__s"]);
  });

  test("carries x-mid from the mid cookie and X-IG-Max-Touch-Points from the browser, else 0", async () => {
    s = await startWebSession();
    await s.adapter().listChats();
    const [request] = s.mock.requestsTo(GRAPHQL_PATH);
    expect(request?.headers.get("x-mid")).toBe("mid-1");
    expect(request?.headers.get("x-ig-max-touch-points")).toBe(String(WEB_HINTS.maxTouchPoints));
    await s.stop();

    s = await startWebSession(undefined, {});
    await s.adapter().listChats();
    expect(s.mock.requestsTo(GRAPHQL_PATH)[0]?.headers.get("x-ig-max-touch-points")).toBe("0");
  });

  test("sends no x-mid without a mid cookie", async () => {
    s = await startWebSession();
    const credentials = { ...s.ctx.credentials, deviceCookies: "{}" };
    const adapter = createInstagramAdapter({ ...s.ctx, credentials }, s.mock.options);
    try {
      await adapter.listChats();
    } finally {
      await adapter.close();
    }

    expect(s.mock.requestsTo(GRAPHQL_PATH)[0]?.headers.has("x-mid")).toBe(false);
  });
});

describe("the page envelope", () => {
  test("counts in base 36 past 9, and a new page object gets its own __s and counter", () => {
    let made = 0;
    const fieldsOf = envelope(() => `s${(made += 1)}`);
    const page = storedFixture(TOKENS, 1);
    const sent = Array.from({ length: 10 }, () => fieldsOf(page));
    expect(sent.map((fields) => fields["__req"])).toEqual([
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "a",
      "b",
    ]);
    expect(fieldsOf({ ...page })).toMatchObject({ __req: "2", __s: "s2" });
    expect(sent[0]?.["__s"]).toBe("s1");
  });

  test("leaves out each field the page lacks, instead of sending it empty", () => {
    const page = {
      ...storedFixture(TOKENS, 1),
      jazoest: undefined,
      cometReq: undefined,
      hasteSession: undefined,
      dpr: undefined,
      spinR: undefined,
      spinB: undefined,
      spinT: undefined,
      hsi: undefined,
      connectionClass: undefined,
      dyn: undefined,
      csr: undefined,
    };
    expect(Object.keys(envelope(() => "s")(page))).toEqual([
      "av",
      "__user",
      "__a",
      "__req",
      "__s",
      "fb_dtsg",
      "lsd",
      "__d",
    ]);
  });

  test("the page as instagram.com serves it sends its exact IG_USER_EIMU as av and its __user 0", () => {
    const html = liveShape(slidePage({ tokens: TOKENS, viewer: true }));
    const { config } = parsePageConfig(htmlScripts(html), () => "device");
    if (config === undefined) throw new Error("the live-shape page keeps its tokens");
    expect(envelope(() => "s")({ ...config, version: 3, capturedAt: 1 })).toMatchObject({
      av: LIVE_EIMU,
      __user: "0",
    });
  });

  test("__s is three lowercase 6-character parts", () => {
    expect(webSessionId()).toMatch(S_FORMAT);
  });
});

describe("the mock's actor rule (main's envelope gets 1357001)", () => {
  let s: WebSession;
  afterEach(async () => {
    await s.stop();
  });

  test.each([
    ["__user is the pk and no av, as main sent", { __user: COOKIES.ds_user_id }],
    ["no av", { __user: PAGE.userId }],
    ["av is not the page's IG_USER_EIMU", { __user: PAGE.userId, av: PAGE.userId }],
  ])("%s", async (_, actor) => {
    s = await startWebSession();
    const form = new URLSearchParams({
      ...actor,
      fb_dtsg: TOKENS.dtsg,
      lsd: TOKENS.lsd,
      fb_api_req_friendly_name: "PolarisDirectInboxQuery",
    });
    const response = await s.mock.fetch(
      new Request(`https://www.instagram.com${GRAPHQL_PATH}`, { method: "POST", body: form }),
    );
    expect(await response.json()).toEqual(NOT_LOGGED_IN);
  });
});
