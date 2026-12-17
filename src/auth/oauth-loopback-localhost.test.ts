import { afterEach, describe, expect, test } from "bun:test";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { oauthLoopback, SUCCESS_TEXT, type Listen } from "./oauth-loopback.ts";
import {
  CODE,
  freePort,
  mockAuth,
  options,
  portOf,
  stopTracked,
  track,
} from "./oauth-loopback.test-support.ts";

afterEach(stopTracked);

const serveOn = (hostname: string, port: number) =>
  track(Bun.serve({ hostname, port, fetch: () => new Response() }));

async function bindBoth(port: number): Promise<void> {
  const held = [serveOn("127.0.0.1", port), serveOn("::1", port)];
  expect(held.map(portOf)).toEqual([port, port]);
  await Promise.all(held.map((server) => server.stop(true)));
}

const redirectPort = (url: string) =>
  Number(new URL(new URL(url).searchParams.get("redirect_uri") ?? "").port);

/** What Bun 1.4 throws for a busy port and for an address it lacks alike (evidence/pr-58). */
const bunListenError = (port: number) =>
  Object.assign(new Error(`Failed to start server. Is port ${port} in use?`), {
    code: "EADDRINUSE",
    errno: 0,
    syscall: "listen",
  });

/** `Bun.serve` except where `fails` says to throw; records every bind and which stay open. */
function injectedListen(fails: (hostname: string, port: number) => boolean) {
  const calls: [string, number][] = [];
  const open = new Set<unknown>();
  const listen: Listen = (hostname, port, fetch) => {
    calls.push([hostname, port]);
    if (fails(hostname, port)) throw bunListenError(port);
    const server = track(Bun.serve({ hostname, port, fetch }));
    open.add(server);
    return {
      port: server.port,
      stop: (force) => (open.delete(server), server.stop(force)),
    };
  };
  return { listen, calls, open };
}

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

const localhost = (port: number) => ({ host: "localhost" as const, port, path: "/callback" });

describe("oauthLoopback on localhost", () => {
  test.each(["127.0.0.1", "::1"])(
    "a program holding only %s gets the port notice, not the redirect",
    async (held) => {
      const port = await freePort();
      serveOn(held, port);
      const urls: string[] = [];
      const { opened } = options(mockAuth("code"), {
        redirect: localhost(port),
        waiting: (url) => urls.push(url),
        timeoutMs: 5_000,
      });
      expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
        kind: "unavailable",
        message: `${port} 포트를 쓰는 중이에요`,
      });
      expect(urls).toEqual([]);
      const free = held === "::1" ? "127.0.0.1" : "::1";
      expect(portOf(serveOn(free, port))).toBe(port);
    },
  );

  test.each([
    ["127.0.0.1", "[::1]"],
    ["[::1]", "127.0.0.1"],
  ])(
    "a callback via %s completes the login, %s then refuses a repeat, and both bind again",
    async (address, other) => {
      const urls: string[] = [];
      const auth = mockAuth("code");
      const browser = browserVia(address, other);
      const { opened } = options(auth, {
        redirect: localhost(0),
        waiting: (url) => urls.push(url),
        openUrl: browser.openUrl,
        // The token exchange waits for the repeat, so both servers are still up when it arrives.
        fetch: (input, init) => browser.repeated.then(() => fetch(input, init)),
      });
      expect(await oauthLoopback(opened)).toEqual({ ok: true, access_token: "xoxp-issued" });
      expect(browser.pages[0]).toContain(SUCCESS_TEXT);
      expect(browser.statuses).toEqual([404]);
      expect(auth.exchanged[0]?.get("code")).toBe(CODE);
      await bindBoth(redirectPort(urls[0] ?? ""));
    },
  );

  test.each(["abort", "timeout"])(
    "both addresses bind again when the login ends by %s",
    async (ending) => {
      const controller = new AbortController();
      const urls: string[] = [];
      const { opened } = options(mockAuth("code"), {
        redirect: localhost(0),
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
      await bindBoth(redirectPort(urls[0] ?? ""));
    },
  );

  test("without IPv6 it binds 127.0.0.1 on port 0 alone and completes there", async () => {
    const { listen, calls, open } = injectedListen((hostname) => hostname === "::1");
    const browser = browserVia("127.0.0.1");
    const { opened } = options(mockAuth("code"), {
      redirect: localhost(0),
      listen,
      openUrl: browser.openUrl,
    });
    await oauthLoopback(opened);
    await browser.repeated;
    expect(browser.pages[0]).toContain(SUCCESS_TEXT);
    expect(calls).toEqual([
      ["::1", 0],
      ["127.0.0.1", 0],
    ]);
    expect(open.size).toBe(0);
  });

  test("port 0 retries with a fresh port when ::1 is taken, and redirects to the final one", async () => {
    let refused = 0;
    const { listen, calls, open } = injectedListen(
      (hostname, port) => hostname === "::1" && port !== 0 && (refused += 1) <= 2,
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
    expect(calls.at(-1)).toEqual(["::1", redirectPort(urls[0] ?? "")]);
    expect(open.size).toBe(0);
  });

  test("port 0 gives up after five attempts with every server stopped", async () => {
    const { listen, calls, open } = injectedListen(
      (hostname, port) => hostname === "::1" && port !== 0,
    );
    const { opened } = options(mockAuth("code"), { redirect: localhost(0), listen });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
      kind: "unavailable",
      message: "로그인용 포트를 열지 못했어요",
    });
    expect(calls.filter(([hostname]) => hostname === "127.0.0.1")).toHaveLength(5);
    expect(open.size).toBe(0);
  });

  test("a fixed port whose ::1 bind fails gives the notice without a retry", async () => {
    const port = await freePort();
    const { listen, calls, open } = injectedListen(
      (hostname, bound) => hostname === "::1" && bound !== 0,
    );
    const { opened } = options(mockAuth("code"), { redirect: localhost(port), listen });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
      message: `${port} 포트를 쓰는 중이에요`,
    });
    expect(calls).toEqual([
      ["::1", 0],
      ["127.0.0.1", port],
      ["::1", port],
    ]);
    expect(open.size).toBe(0);
  });
});
