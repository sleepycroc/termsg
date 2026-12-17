import { afterEach, describe, expect, test } from "bun:test";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { oauthLoopback } from "./oauth-loopback.ts";
import {
  localhost,
  mockAuth,
  options,
  recordingListen,
  stopped,
  stopTracked,
} from "./oauth-loopback.test-support.ts";

afterEach(stopTracked);

/** A fixed redirect port; these logins open no socket, so nothing else can hold it. */
const FIXED_PORT = 8_765;

/**
 * A socketless login whose bind calls may abort it; it records whether it ever announced or opened
 * a URL.
 */
function abortable(
  port: number,
  bind: (abort: () => void, hostname: string, at: number) => boolean,
) {
  const controller = new AbortController();
  const announced: string[] = [];
  const recorded = recordingListen((hostname, at) => bind(() => controller.abort(), hostname, at));
  const { opened } = options(mockAuth("code"), {
    redirect: localhost(port),
    signal: controller.signal,
    listen: recorded.listen,
    timeoutMs: 2_000,
    waiting: (url) => announced.push(`waiting ${url}`),
    openUrl: async (url) => {
      announced.push(`opened ${url}`);
    },
  });
  return { controller, announced, ...recorded, login: () => oauthLoopback(opened) };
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
    const run = abortable(FIXED_PORT, (abort, hostname, at) => {
      if (hostname === "::1" && at === 0) abort();
      return absent;
    });
    expect(await rejectionOf(run.login())).toMatchObject({ name: "AbortError" });
    expect(run.calls).toEqual([["::1", 0]]);
    expect(run.announced).toEqual([]);
    expect(run.servers).toEqual(absent ? [] : [stopped("::1", run.servers[0]?.port ?? 0, true)]);
    expect(run.open.size).toBe(0);
  });

  test("between port 0 retries stops retrying and stops the server it tried", async () => {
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
    expect(run.servers.slice(1)).toEqual([stopped("127.0.0.1", tried, true)]);
    expect(run.announced).toEqual([]);
    expect(run.open.size).toBe(0);
  });

  test("right after both servers bind stops them before announcing the URL", async () => {
    const run = abortable(0, (abort, hostname, at) => {
      if (hostname === "::1" && at !== 0) abort();
      return false;
    });
    expect(await rejectionOf(run.login())).toMatchObject({ name: "AbortError" });
    const port = run.calls.at(-1)?.[1] ?? 0;
    expect(run.calls.map(([hostname]) => hostname)).toEqual(["::1", "127.0.0.1", "::1"]);
    expect(run.servers.slice(1)).toEqual([
      stopped("127.0.0.1", port, true),
      stopped("::1", port, true),
    ]);
    expect(run.announced).toEqual([]);
    expect(run.open.size).toBe(0);
  });
});

test("a 127.0.0.1 redirect binds 127.0.0.1 alone, with no IPv6 probe", async () => {
  const { listen, calls, servers, open } = recordingListen(undefined, { real: true });
  const { opened } = options(mockAuth("code"), { listen });
  expect(await oauthLoopback(opened)).toEqual({ ok: true, access_token: "xoxp-issued" });
  expect(calls).toEqual([["127.0.0.1", 0]]);
  expect(servers).toEqual([stopped("127.0.0.1", servers[0]?.port ?? 0, false)]);
  expect(open.size).toBe(0);
});
