import { afterEach, describe, expect, test } from "bun:test";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { oauthLoopback, SUCCESS_TEXT } from "./oauth-loopback.ts";
import {
  CODE,
  localhost,
  mockAuth,
  options,
  recordingListen,
  redirectPort,
  stopped,
  stopTracked,
} from "./oauth-loopback.test-support.ts";

afterEach(stopTracked);

/** A fixed redirect port; the logins that use it open no socket, so nothing else can hold it. */
const FIXED_PORT = 8_765;

/**
 * A browser that resolved `localhost` to `address`: it follows the redirect there, then repeats the
 * callback on `other`, if given, and settles `repeated`.
 */
function browserVia(address: string, other?: string) {
  const statuses: number[] = [];
  const pages: string[] = [];
  const repeated = Promise.withResolvers<void>();
  const openUrl = async (url: string) => {
    const location = (await fetch(url, { redirect: "manual" })).headers.get("location") ?? "";
    const callback = new URL(location);
    callback.hostname = address;
    pages.push(await (await fetch(callback)).text());
    if (other !== undefined) {
      callback.hostname = other;
      statuses.push((await fetch(callback)).status);
    }
    repeated.resolve();
  };
  return { openUrl, statuses, pages, repeated: repeated.promise };
}

describe("oauthLoopback on localhost", () => {
  test.each(["127.0.0.1", "::1"])(
    "a program holding only %s gets the port notice, not the redirect",
    async (held) => {
      const { listen, calls, servers, open } = recordingListen(
        (hostname, port) => hostname === held && port === FIXED_PORT,
      );
      const urls: string[] = [];
      const { opened } = options(mockAuth("code"), {
        redirect: localhost(FIXED_PORT),
        listen,
        waiting: (url) => urls.push(url),
      });
      expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
        kind: "unavailable",
        message: `${FIXED_PORT} 포트를 쓰는 중이에요`,
      });
      // ::1 is tried only once 127.0.0.1 is bound, and that bind is then stopped.
      const ipv6Tried = held === "::1";
      const binds: [string, number][] = [
        ["::1", 0],
        ["127.0.0.1", FIXED_PORT],
      ];
      if (ipv6Tried) binds.push(["::1", FIXED_PORT]);
      expect(calls).toEqual(binds);
      const ipv4 = ipv6Tried ? [stopped("127.0.0.1", FIXED_PORT, true)] : [];
      expect(servers.slice(1)).toEqual(ipv4);
      expect(open.size).toBe(0);
      expect(urls).toEqual([]);
    },
  );

  test.each([
    ["127.0.0.1", "[::1]"],
    ["[::1]", "127.0.0.1"],
  ])(
    "a callback via %s completes the login, %s then refuses a repeat, and both servers stop",
    async (address, other) => {
      const { listen, servers, open } = recordingListen(undefined, { real: true });
      const urls: string[] = [];
      const auth = mockAuth("code");
      const browser = browserVia(address, other);
      const { opened } = options(auth, {
        redirect: localhost(0),
        listen,
        waiting: (url) => urls.push(url),
        openUrl: browser.openUrl,
        // The token exchange waits for the repeat, so both servers are still up when it arrives.
        fetch: (input, init) => browser.repeated.then(() => fetch(input, init)),
      });
      expect(await oauthLoopback(opened)).toEqual({ ok: true, access_token: "xoxp-issued" });
      expect(browser.pages[0]).toContain(SUCCESS_TEXT);
      expect(browser.statuses).toEqual([404]);
      expect(auth.exchanged[0]?.get("code")).toBe(CODE);
      const port = redirectPort(urls[0] ?? "");
      expect(servers.slice(1)).toEqual([
        stopped("127.0.0.1", port, false),
        stopped("::1", port, false),
      ]);
      expect(open.size).toBe(0);
    },
  );

  test.each(["abort", "timeout"])(
    "both servers stop, forced, when the login ends by %s",
    async (ending) => {
      const { listen, servers, open } = recordingListen();
      const controller = new AbortController();
      const urls: string[] = [];
      const { opened } = options(mockAuth("code"), {
        redirect: localhost(0),
        listen,
        signal: controller.signal,
        timeoutMs: ending === "timeout" ? 1 : 60_000,
        waiting: (url) => {
          urls.push(url);
          if (ending === "abort") controller.abort();
        },
        openUrl: async () => {},
      });
      expect(await rejectionOf(oauthLoopback(opened))).toMatchObject(
        ending === "abort" ? { name: "AbortError" } : { message: "로그인 시간이 지났어요" },
      );
      const port = redirectPort(urls[0] ?? "");
      expect(servers.slice(1)).toEqual([
        stopped("127.0.0.1", port, true),
        stopped("::1", port, true),
      ]);
      expect(open.size).toBe(0);
    },
  );

  test("without IPv6 it binds 127.0.0.1 on port 0 alone and completes there", async () => {
    const { listen, calls, servers, open } = recordingListen((hostname) => hostname === "::1", {
      real: true,
    });
    const urls: string[] = [];
    const browser = browserVia("127.0.0.1");
    const { opened } = options(mockAuth("code"), {
      redirect: localhost(0),
      listen,
      waiting: (url) => urls.push(url),
      openUrl: browser.openUrl,
    });
    await oauthLoopback(opened);
    await browser.repeated;
    expect(browser.pages[0]).toContain(SUCCESS_TEXT);
    expect(calls).toEqual([
      ["::1", 0],
      ["127.0.0.1", 0],
    ]);
    expect(servers).toEqual([stopped("127.0.0.1", redirectPort(urls[0] ?? ""), false)]);
    expect(open.size).toBe(0);
  });

  test("port 0 retries with a fresh port when ::1 is taken, and redirects to the final one", async () => {
    let refused = 0;
    const { listen, calls, servers, open } = recordingListen(
      (hostname, port) => hostname === "::1" && port !== 0 && (refused += 1) <= 2,
      { real: true },
    );
    const urls: string[] = [];
    const browser = browserVia("[::1]");
    const { opened } = options(mockAuth("code"), {
      redirect: localhost(0),
      listen,
      waiting: (url) => urls.push(url),
      openUrl: browser.openUrl,
    });
    await oauthLoopback(opened);
    await browser.repeated;
    expect(browser.pages[0]).toContain(SUCCESS_TEXT);
    const binds = calls.slice(1).map(([hostname]) => hostname);
    expect(binds).toEqual(["127.0.0.1", "::1", "127.0.0.1", "::1", "127.0.0.1", "::1"]);
    const port = redirectPort(urls[0] ?? "");
    expect(calls.at(-1)).toEqual(["::1", port]);
    const [first, second] = servers.slice(1).map((server) => server.port);
    expect(servers.slice(1)).toEqual([
      stopped("127.0.0.1", first ?? 0, true),
      stopped("127.0.0.1", second ?? 0, true),
      stopped("127.0.0.1", port, false),
      stopped("::1", port, false),
    ]);
    expect(open.size).toBe(0);
  });

  test("port 0 gives up after five attempts with every server stopped", async () => {
    const { listen, calls, servers, open } = recordingListen(
      (hostname, port) => hostname === "::1" && port !== 0,
    );
    const { opened } = options(mockAuth("code"), { redirect: localhost(0), listen });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
      kind: "unavailable",
      message: "로그인용 포트를 열지 못했어요",
    });
    expect(calls.filter(([hostname]) => hostname === "127.0.0.1")).toHaveLength(5);
    expect(servers).toHaveLength(6);
    expect(servers.every((server) => server.stops.length === 1 && server.stops[0])).toBe(true);
    expect(open.size).toBe(0);
  });

  test("a fixed port whose ::1 bind fails gives the notice without a retry", async () => {
    const { listen, calls, servers, open } = recordingListen(
      (hostname, bound) => hostname === "::1" && bound !== 0,
    );
    const { opened } = options(mockAuth("code"), { redirect: localhost(FIXED_PORT), listen });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
      message: `${FIXED_PORT} 포트를 쓰는 중이에요`,
    });
    expect(calls).toEqual([
      ["::1", 0],
      ["127.0.0.1", FIXED_PORT],
      ["::1", FIXED_PORT],
    ]);
    expect(servers.slice(1)).toEqual([stopped("127.0.0.1", FIXED_PORT, true)]);
    expect(open.size).toBe(0);
  });
});
