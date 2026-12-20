import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createInstagramAdapter, DEFAULT_INSTAGRAM_OPTIONS } from "./adapter.ts";
import { BUN_WEB_FETCH, CHROME_WEB_FETCH, netOver } from "./chrome/net.ts";
import { switchedOn } from "./chrome/switched-on.test-support.ts";
import { TEMPLATES, WEBSOCKET_TEMPLATE } from "./chrome/templates.ts";
import { helperError } from "./chrome/texts.ts";
import { INBOX, runLogin, stopLogin } from "./login.test-support.ts";
import { startInstagramMock, tempContext, type InstagramMock } from "./mock.test-support.ts";
import { startHarness, type Harness } from "./realtime/harness.test-support.ts";
import { startWebSession, type WebSession } from "./web/session.test-support.ts";

const LIVE_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const UA_159 =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const HINTS = JSON.stringify({
  brands: [
    { brand: "Google Chrome", version: "159" },
    { brand: "Chromium", version: "159" },
  ],
  platform: "macOS",
  mobile: false,
});

/** A stand-in for the global `fetch`, with Bun's `preconnect` kept. */
const stubFetch = (call: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) =>
  Object.assign(call, { preconnect: globalThis.fetch.preconnect });

let s: WebSession | undefined;
let mock: InstagramMock | undefined;
let h: Harness | undefined;
afterEach(async () => {
  await s?.stop();
  await mock?.stop();
  await h?.stop();
  await stopLogin();
  s = undefined;
  mock = undefined;
  h = undefined;
});

describe("the Chrome switch, on by default (PR-C)", () => {
  test("the production login runs the preflight and checks the inbox through the Chrome helper", async () => {
    const on = switchedOn(async () => new Response("inbox"));
    const open = spyOn(CHROME_WEB_FETCH, "open").mockImplementation(() => netOver(on.helper));
    const run = await runLogin({
      navigations: [INBOX, undefined],
      webFetch: "default",
      browserUserAgent: UA_159,
    }).finally(() => open.mockRestore());

    expect(run.error).toBeUndefined();
    expect(on.calls.ready).toBe(1);
    expect(on.heads.map((head) => [head.url, head.target])).toContainEqual([INBOX, "chrome154"]);
  });

  test("an adapter on the production options sends a web session's GraphQL through the Chrome helper", async () => {
    s = await startWebSession();
    const on = switchedOn(s.mock.fetch);
    const open = spyOn(CHROME_WEB_FETCH, "open").mockImplementation(() => netOver(on.helper));
    const options = {
      ...DEFAULT_INSTAGRAM_OPTIONS,
      restFetch: s.mock.fetch,
      wait: s.mock.options.wait,
      random: s.mock.options.random,
    };
    const credentials = { ...s.ctx.credentials, userAgent: UA_159 };
    const adapter = createInstagramAdapter({ ...s.ctx, credentials }, options);
    await adapter.listChats().finally(() => open.mockRestore());
    await adapter.close();

    expect(DEFAULT_INSTAGRAM_OPTIONS.webFetch).toBe(CHROME_WEB_FETCH);
    expect(on.heads.map((head) => new URL(head.url).pathname)).toContain("/api/graphql");
  });
});

describe("the Chrome switch, off through Deps", () => {
  test("a login with the switch off uses Bun's global fetch and never installs, spawns or runs a preflight", async () => {
    // The installer, the helper and the preflight are reachable only through the switch's open().
    const open = spyOn(CHROME_WEB_FETCH, "open").mockImplementation(() => {
      throw new Error("the Chrome helper was opened");
    });
    const original = globalThis.fetch;
    const seen: string[] = [];
    const global = spyOn(globalThis, "fetch").mockImplementation(
      stubFetch(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url !== INBOX) return original(input, init);
        seen.push(url);
        return new Response("inbox");
      }),
    );
    const run = await runLogin({
      navigations: [INBOX, undefined],
      webFetch: BUN_WEB_FETCH,
      browserUserAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/170.0.0.0",
    });
    global.mockRestore();
    open.mockRestore();

    expect(run.error).toBeUndefined();
    expect(seen).toEqual([INBOX]);
    expect(open).not.toHaveBeenCalled();
  });

  test("an adapter with the switch off sends a web session's GraphQL through Bun's global fetch", async () => {
    s = await startWebSession();
    const session = s;
    const open = spyOn(CHROME_WEB_FETCH, "open").mockImplementation(() => {
      throw new Error("the Chrome helper was opened");
    });
    const original = globalThis.fetch;
    const seen: string[] = [];
    const global = spyOn(globalThis, "fetch").mockImplementation(
      stubFetch(async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (new URL(url).hostname === "127.0.0.1") return original(input, init);
        seen.push(new URL(url).pathname);
        return session.mock.fetch(input instanceof Request ? input : new Request(url, init));
      }),
    );
    const options = {
      ...DEFAULT_INSTAGRAM_OPTIONS,
      webFetch: BUN_WEB_FETCH,
      restFetch: session.mock.fetch,
      wait: session.mock.options.wait,
      random: session.mock.options.random,
    };
    const adapter = createInstagramAdapter(session.ctx, options);
    await adapter.listChats().finally(() => {
      global.mockRestore();
      open.mockRestore();
    });
    await adapter.close();

    expect(seen).toContain("/api/graphql");
    expect(open).not.toHaveBeenCalled();
  });
});

describe("the Chrome switch, on through the options", () => {
  test("a web session's realtime socket goes through the helper in the upgrade template's order", async () => {
    let on: ReturnType<typeof switchedOn> | undefined;
    h = await startHarness({ userAgent: UA_159 }, (route) => (on = switchedOn(route)).webFetch);
    await h.openLive();

    const head = on?.sockets[0];
    expect(head?.target).toBe("chrome154");
    expect(head?.order).toEqual([...WEBSOCKET_TEMPLATE]);
    expect(head?.headers.map(([name]) => name)).toEqual([
      "Pragma",
      "Cache-Control",
      "User-Agent",
      "Origin",
      "Accept-Encoding",
      "Accept-Language",
      "Cookie",
    ]);
    expect(new Map(head?.headers).get("User-Agent")).toBe(UA_159);
    expect(h.gateway.upgrades[0]?.headers.get("sec-fetch-mode")).toBeNull();
  });

  test("a mobile session never opens the Chrome network", async () => {
    mock = startInstagramMock();
    const on = switchedOn(mock.fetch);
    const ctx = await tempContext();
    const adapter = createInstagramAdapter(ctx, { ...mock.options, webFetch: on.webFetch });
    await adapter.listChats().catch(() => undefined);
    await adapter.close();
    await ctx.cleanup();

    expect(on.calls.open).toBe(0);
    expect(on.heads).toEqual([]);
  });

  test("a web session sends the stored UA and hints byte for byte, in the cors template's order", async () => {
    s = await startWebSession();
    const on = switchedOn(s.mock.fetch);
    const credentials = { ...s.ctx.credentials, userAgent: UA_159, clientHints: HINTS };
    const adapter = createInstagramAdapter(
      { ...s.ctx, credentials },
      { ...s.mock.options, webFetch: on.webFetch },
    );
    await adapter.listChats();
    await adapter.close();

    const graphql = on.heads.filter((head) => head.url.endsWith("/api/graphql"));
    expect(graphql.length).toBeGreaterThan(0);
    for (const head of graphql) {
      const values = new Map(head.headers);
      expect(head.target).toBe("chrome154");
      expect(values.get("user-agent")).toBe(UA_159);
      expect(values.get("sec-ch-ua")).toBe('"Google Chrome";v="159", "Chromium";v="159"');
      expect(values.get("sec-ch-ua-platform")).toBe('"macOS"');
      const names = [...new Set(head.headers.map(([name]) => name))];
      const template = TEMPLATES["cors"]?.names ?? [];
      expect(names).toEqual(template.filter((name) => names.includes(name)));
    }
  });
});

describe("the Chrome switch, on at login", () => {
  test("the inbox check sends documentHeaders with the live browser's jar, UA and hints", async () => {
    const on = switchedOn(async () => new Response("inbox"));
    const run = await runLogin({
      navigations: [INBOX, undefined],
      webFetch: on.webFetch,
      browserUserAgent: UA_159,
      page: { userAgent: LIVE_UA },
    });

    expect(run.error).toBeUndefined();
    const check = on.heads.find((head) => head.url === INBOX);
    const values = new Map(check?.headers);
    expect(check?.target).toBe("chrome154");
    expect(values.get("user-agent")).toBe(LIVE_UA);
    expect(values.get("sec-ch-ua")).toBe('"Chromium";v="141", "Not?A_Brand";v="8"');
    expect(values.get("sec-fetch-mode")).toBe("navigate");
    expect(
      check?.headers.filter(([name]) => name === "cookie").map(([, value]) => value),
    ).toContain("sessionid=111%3Aabc");
    expect(on.calls).toEqual({ open: 2, ready: 1 });
  });

  test("a failed preflight ends the login before the login page loads, with its text", async () => {
    const on = switchedOn(async () => new Response("inbox"));
    on.failWith(helperError("tcc: error"));
    const run = await runLogin({
      navigations: [INBOX, undefined],
      webFetch: on.webFetch,
      browserUserAgent: UA_159,
    });

    expect(run.error).toMatchObject({
      kind: "unavailable",
      message: "인스타 네트워크 도우미를 시작하지 못했어요: tcc: error",
    });
    expect(run.fake.opened).toEqual([]);
  });

  test.each([
    [
      "a Windows browser",
      UA_159.replace("Macintosh; Intel Mac OS X 10_15_7", "Windows NT 10.0; Win64; x64"),
      "윈도우의 인스타 연결은 아직 지원하지 않아요",
    ],
    [
      "a too-new Chrome",
      UA_159.replace("Chrome/159", "Chrome/170"),
      "브라우저 크롬 170 버전에 맞는 네트워크 프로필이 없어요. termsg를 업데이트해 주세요",
    ],
  ])(
    "%s is refused at login with the profile text, as unavailable",
    async (_what, userAgent, text) => {
      const on = switchedOn(async () => new Response("inbox"));
      const run = await runLogin({
        navigations: [INBOX, undefined],
        webFetch: on.webFetch,
        browserUserAgent: userAgent,
      });

      expect(run.error).toMatchObject({ kind: "unavailable", message: text });
      expect(on.calls.ready).toBe(0);
      expect(run.fake.opened).toEqual([]);
    },
  );
});
