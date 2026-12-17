import { afterEach, describe, expect, test } from "bun:test";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { oauthLoopback } from "./oauth-loopback.ts";
import {
  bindBoth,
  freePort,
  injectedListen,
  localhost,
  mockAuth,
  options,
  stopTracked,
} from "./oauth-loopback.test-support.ts";

afterEach(stopTracked);

/** A login whose bind calls may abort it; it records whether it ever announced or opened a URL. */
function abortable(
  port: number,
  bind: (abort: () => void, hostname: string, at: number) => boolean,
) {
  const controller = new AbortController();
  const announced: string[] = [];
  const injected = injectedListen((hostname, at) => bind(() => controller.abort(), hostname, at));
  const { opened } = options(mockAuth("code"), {
    redirect: localhost(port),
    signal: controller.signal,
    listen: injected.listen,
    timeoutMs: 2_000,
    waiting: (url) => announced.push(`waiting ${url}`),
    openUrl: async (url) => {
      announced.push(`opened ${url}`);
    },
  });
  return { controller, announced, ...injected, login: () => oauthLoopback(opened) };
}

describe("an abort while the login binds its servers", () => {
  test("before the first bind rejects without binding anything", async () => {
    const run = abortable(0, () => false);
    const login = run.login();
    run.controller.abort();
    expect(await rejectionOf(login)).toMatchObject({ name: "AbortError" });
    expect(run.calls).toEqual([]);
    expect(run.announced).toEqual([]);
  });

  test.each([
    ["present", false],
    ["absent", true],
  ])("during the IPv6 probe (IPv6 %s) binds nothing more", async (_, absent) => {
    const port = await freePort();
    const run = abortable(port, (abort, hostname, at) => {
      if (hostname === "::1" && at === 0) abort();
      return absent;
    });
    expect(await rejectionOf(run.login())).toMatchObject({ name: "AbortError" });
    expect(run.calls).toEqual([["::1", 0]]);
    expect(run.announced).toEqual([]);
    expect(run.open.size).toBe(0);
    await bindBoth(port);
  });

  test("between port 0 retries stops retrying and frees the port it tried", async () => {
    const run = abortable(0, (abort, hostname, at) => {
      if (hostname !== "::1" || at === 0) return false;
      abort();
      return true;
    });
    expect(await rejectionOf(run.login())).toMatchObject({ name: "AbortError" });
    const tried = run.calls.at(-1)?.[1] ?? 0;
    expect(run.calls).toEqual([
      ["::1", 0],
      ["127.0.0.1", 0],
      ["::1", tried],
    ]);
    expect(run.announced).toEqual([]);
    expect(run.open.size).toBe(0);
    await bindBoth(tried);
  });

  test("right after both servers bind stops them before announcing the URL", async () => {
    const run = abortable(0, (abort, hostname, at) => {
      if (hostname === "::1" && at !== 0) abort();
      return false;
    });
    expect(await rejectionOf(run.login())).toMatchObject({ name: "AbortError" });
    expect(run.calls.map(([hostname]) => hostname)).toEqual(["::1", "127.0.0.1", "::1"]);
    expect(run.announced).toEqual([]);
    expect(run.open.size).toBe(0);
    await bindBoth(run.calls.at(-1)?.[1] ?? 0);
  });
});

test("a 127.0.0.1 redirect binds 127.0.0.1 alone, with no IPv6 probe", async () => {
  const { listen, calls, open } = injectedListen(() => false);
  const { opened } = options(mockAuth("code"), { listen });
  expect(await oauthLoopback(opened)).toEqual({ ok: true, access_token: "xoxp-issued" });
  expect(calls).toEqual([["127.0.0.1", 0]]);
  expect(open.size).toBe(0);
});
