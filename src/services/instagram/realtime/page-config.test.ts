import { describe, expect, test } from "bun:test";
import { PAGE, slidePage } from "../web/slide-fixtures.test-support.ts";
import { inboxPage } from "./fake-gateway.test-support.ts";
import { parsePageConfig } from "./page-config.ts";
import { configEntries, htmlScripts } from "./page-parse.ts";

const TOKENS = { dtsg: "dtsg-qa", lsd: "lsd-qa" };
const parse = (html: string) => parsePageConfig(htmlScripts(html), () => "random");
const sjs = (body: unknown) =>
  `<script type="application/json" data-sjs>${JSON.stringify(body)}</script>`;
const handle = (...items: unknown[]) => ["ScheduledServerJS", "handle", null, items];

describe("inbox page config", () => {
  test("reads the tokens, the viewer and the socket's ids from data-sjs scripts, past a raw decoy", () => {
    const html = inboxPage();
    expect(html.indexOf('"PolarisViewer",[],{"note"')).toBeLessThan(html.indexOf("owner.ig"));

    expect(parse(html)).toEqual({
      config: {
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
      },
      found: [
        "PolarisViewer",
        "CurrentUserInitialData",
        "LSD",
        "DTSGInitData",
        "IGDMqttWebDeviceID",
        "DGWWebConfig",
        "SiteData",
        "WebConnectionClassServerGuess",
        "__eqmc",
      ],
    });
  });

  test("a document with tokens but no viewer still gives a config, without viewer fields", () => {
    expect(parse(slidePage({ tokens: TOKENS, viewer: false })).config).toMatchObject({
      dtsg: "dtsg-qa",
      viewerFbid: undefined,
      viewerId: undefined,
      username: undefined,
      viewerEimu: undefined,
    });
  });

  test("a document without DTSG or LSD gives no config and names what it found", () => {
    expect(parse(slidePage({ tokens: undefined, viewer: true }))).toEqual({
      config: undefined,
      found: [
        "PolarisViewer",
        "CurrentUserInitialData",
        "IGDMqttWebDeviceID",
        "DGWWebConfig",
        "SiteData",
        "WebConnectionClassServerGuess",
        "__eqmc",
      ],
    });
  });

  test("takes DTSGInitialData when DTSGInitData is absent", () => {
    const html = slidePage({ tokens: TOKENS, viewer: true }).replace(
      '"DTSGInitData"',
      '"DTSGInitialData"',
    );
    expect(parse(html).config?.dtsg).toBe("dtsg-qa");
  });

  test("makes up a device id when the page has none", () => {
    const html = inboxPage().replaceAll('"IGDMqttWebDeviceID"', '"Other"');
    expect(parse(html).config?.deviceId).toBe("random");
  });

  test("keeps IG_USER_EIMU only when PolarisViewer's fbid is NON_FACEBOOK_USER_ID", () => {
    const html = inboxPage().replace(
      '"NON_FACEBOOK_USER_ID":"17841400000000111"',
      '"NON_FACEBOOK_USER_ID":"5"',
    );
    expect(parse(html).config?.viewerEimu).toBeUndefined();
  });

  test("only application/json scripts count; others and broken JSON are skipped", () => {
    const entry = { require: [handle([["LSD", [], { token: "plain" }, 1]])] };
    const html = `<script>${JSON.stringify(entry)}</script><script type="application/json">{broken</script>`;
    expect(htmlScripts(html)).toMatchObject({ json: ["{broken"], sjs: 0 });
    expect(configEntries(htmlScripts(html).json).size).toBe(0);
  });

  test("define entries count only with an id above 0, read by position whatever the deps; later ones win", () => {
    const html =
      sjs({ require: [handle([["LSD", ["A", "B"], { token: "first" }, 3]])] }) +
      sjs({ require: [handle([["LSD", [], { token: "zero" }, 0]])] }) +
      sjs({ require: [handle({ __bbox: { define: [["LSD", [], { token: "last" }, 4]] } })] });
    expect(configEntries(htmlScripts(html).json).get("LSD")).toEqual({ token: "last" });
  });

  test("walks __bbox.require into nested ScheduledServerJS handles; other modules are ignored", () => {
    const nested = handle([["DGWWebConfig", [], { appId: "n" }, 2]]);
    const html = sjs({
      require: [
        ["ScheduledServerJSWithCSS", "handle", null, [{ __bbox: { require: [nested] } }]],
        ["ScheduledServerJS", "other", null, [[["LSD", [], { token: "no" }, 1]]]],
        ["SomethingElse", "handle", null, [[["LSD", [], { token: "no" }, 1]]]],
      ],
    });
    const entries = configEntries(htmlScripts(html).json);
    expect([...entries.keys()]).toEqual(["DGWWebConfig"]);
  });

  test("counts data-sjs scripts and keeps the title short", () => {
    const html = `<title>  ${"x".repeat(80)}\n</title>${sjs({})}${sjs({})}<script type="application/json">{}</script>`;
    expect(htmlScripts(html)).toMatchObject({ sjs: 2, title: "x".repeat(60), bytes: html.length });
    expect(htmlScripts(html).json).toHaveLength(3);
  });
});
