import { afterEach, describe, expect, test } from "bun:test";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { AdapterError } from "../core/errors.ts";
import { oauthLoopback, SUCCESS_TEXT } from "./oauth-loopback.ts";
import {
  CODE,
  mockAuth,
  options,
  portOf,
  recordingListen,
  stopped,
  stopTracked,
  track,
} from "./oauth-loopback.test-support.ts";

afterEach(stopTracked);

describe("oauthLoopback", () => {
  test("sends an S256 challenge of the verifier it later posts, and returns the token JSON", async () => {
    const auth = mockAuth("code");
    const { opened, pages } = options(auth);
    const json = await oauthLoopback(opened);

    expect(json).toEqual({ ok: true, access_token: "xoxp-issued" });
    const [query] = auth.authorized;
    const [form] = auth.exchanged;
    const verifier = form?.get("code_verifier") ?? "";
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    const sha256 = new Bun.CryptoHasher("sha256").update(verifier).digest("base64url");
    expect(query?.get("code_challenge")).toBe(sha256);
    expect(query?.get("code_challenge_method")).toBe("S256");
    expect(query?.get("user_scope")).toBe("channels:history");
    expect(query?.get("state")?.length).toBeGreaterThanOrEqual(43);
    expect(form?.get("code")).toBe(CODE);
    expect(form?.get("client_id")).toBe("client-1");
    expect(form?.get("grant_type")).toBe("authorization_code");
    expect(form?.get("redirect_uri")).toBe(query?.get("redirect_uri") ?? "missing");
    expect(form?.has("client_secret")).toBe(false);
    expect(pages[0]).toContain(SUCCESS_TEXT);
    expect(pages[0]).not.toContain(CODE);
  });

  test("answers only the callback path and posts the optional client secret", async () => {
    const auth = mockAuth("code");
    const statuses: number[] = [];
    const { opened } = options(auth, {
      clientSecret: "shh",
      openUrl: async (url) => {
        const redirect = new URL(new URL(url).searchParams.get("redirect_uri") ?? "");
        statuses.push((await fetch(new URL("/other", redirect))).status);
        await fetch(url);
      },
    });
    await oauthLoopback(opened);
    expect(statuses).toEqual([404]);
    expect(auth.exchanged[0]?.get("client_secret")).toBe("shh");
  });

  test("stops after the first valid callback: a repeat is refused, then the server stops", async () => {
    const { listen, servers, open } = recordingListen(undefined, { real: true });
    const repeated = Promise.withResolvers<void>();
    const statuses: number[] = [];
    let callbackUrl = "";
    const { opened } = options(mockAuth("code"), {
      listen,
      openUrl: async (url) => {
        const first = await fetch(url);
        await first.text();
        callbackUrl = first.url;
        statuses.push((await fetch(callbackUrl)).status);
        repeated.resolve();
      },
      // The token exchange waits for the repeat, so the server is still up when it arrives.
      fetch: (input, init) => repeated.promise.then(() => fetch(input, init)),
    });
    await oauthLoopback(opened);
    expect(new URL(callbackUrl).searchParams.get("code")).toBe(CODE);
    expect(statuses).toEqual([404]);
    expect(servers).toEqual([stopped("127.0.0.1", Number(new URL(callbackUrl).port), false)]);
    expect(open.size).toBe(0);
  });

  test("rejects a callback whose state does not match", async () => {
    const { opened } = options(mockAuth("wrong-state"));
    const error = await rejectionOf(oauthLoopback(opened));
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ kind: "auth", message: "로그인 응답의 state 가 맞지 않아요" });
  });

  test("turns access_denied into its own error and exchanges nothing", async () => {
    const auth = mockAuth("denied");
    const error = await rejectionOf(oauthLoopback(options(auth).opened));
    expect(error).toMatchObject({ kind: "auth", message: "로그인을 취소했어요" });
    expect(auth.exchanged).toEqual([]);
  });

  test("an abort while waiting rejects with its reason and stops the server", async () => {
    // No socket opens, so this fixed port cannot be taken by another test.
    const port = 8_765;
    const { listen, servers, open } = recordingListen();
    const controller = new AbortController();
    const { opened } = options(mockAuth("code"), {
      redirect: { host: "127.0.0.1", port, path: "/callback" },
      listen,
      signal: controller.signal,
      waiting: () => controller.abort(),
      openUrl: async () => {},
    });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({ name: "AbortError" });
    expect(servers).toEqual([stopped("127.0.0.1", port, true)]);
    expect(open.size).toBe(0);
  });

  test("a busy fixed port gives its own error", async () => {
    // The one real holder, on a port-0 bind: Bun's own EADDRINUSE must reach the login unchanged.
    const busy = track(Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }));
    const port = portOf(busy);
    const { opened } = options(mockAuth("code"), {
      redirect: { host: "127.0.0.1", port, path: "/callback" },
    });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
      kind: "unavailable",
      message: `${port} 포트를 쓰는 중이에요`,
    });
  });

  test("gives up after the timeout with its own error", async () => {
    const { opened } = options(mockAuth("code"), { timeoutMs: 1, openUrl: async () => {} });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({
      kind: "auth",
      message: "로그인 시간이 지났어요",
    });
  });
});
