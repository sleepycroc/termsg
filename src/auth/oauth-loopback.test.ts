import { afterEach, describe, expect, test } from "bun:test";
import { rejectionOf } from "../config/fixtures.test-support.ts";
import { AdapterError } from "../core/errors.ts";
import { oauthLoopback, SUCCESS_TEXT, type LoopbackOptions } from "./oauth-loopback.ts";

const CODE = "auth-code-789";

type Answer = "code" | "wrong-state" | "denied";

/** An authorization server on 127.0.0.1 that redirects back at once and issues a token. */
function authServer(answer: Answer) {
  const authorized: URLSearchParams[] = [];
  const exchanged: URLSearchParams[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/token") {
        exchanged.push(new URLSearchParams(await request.text()));
        return Response.json({ ok: true, access_token: "xoxp-issued" });
      }
      authorized.push(url.searchParams);
      const back = new URL(url.searchParams.get("redirect_uri") ?? "");
      const state = url.searchParams.get("state") ?? "";
      if (answer === "denied") back.searchParams.set("error", "access_denied");
      else back.searchParams.set("code", CODE);
      back.searchParams.set("state", answer === "wrong-state" ? `${state}x` : state);
      return Response.redirect(back.href, 302);
    },
  });
  return { server, authorized, exchanged, url: (path: string) => new URL(path, server.url).href };
}

let servers: { stop(force: boolean): Promise<void> }[] = [];

function portOf(server: { readonly port: number | undefined }): number {
  if (server.port === undefined) throw new Error("the test server has no port");
  return server.port;
}
afterEach(async () => {
  await Promise.all(servers.map((server) => server.stop(true)));
  servers = [];
});

function mockAuth(answer: Answer) {
  const auth = authServer(answer);
  servers.push(auth.server);
  return auth;
}

/** A port that was free a moment ago. */
async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portOf(probe);
  await probe.stop(true);
  return port;
}

function options(auth: ReturnType<typeof authServer>, overrides: Partial<LoopbackOptions> = {}) {
  const pages: string[] = [];
  const opened: LoopbackOptions = {
    authorizeUrl: auth.url("/authorize"),
    tokenUrl: auth.url("/token"),
    clientId: "client-1",
    params: { user_scope: "channels:history" },
    redirect: { host: "127.0.0.1", port: 0, path: "/callback" },
    signal: new AbortController().signal,
    waiting: () => {},
    // Like a TERMSG_BROWSER script: GET the URL and follow the redirect back to the loopback.
    openUrl: async (url) => {
      pages.push(await (await fetch(url)).text());
    },
    fetch: (input, init) => fetch(input, init),
    ...overrides,
  };
  return { opened, pages };
}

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

  test("stops after the first valid callback: a repeat is refused, then the port is closed", async () => {
    const repeated = Promise.withResolvers<void>();
    const statuses: number[] = [];
    let callbackUrl = "";
    const { opened } = options(mockAuth("code"), {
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
    expect(await rejectionOf(fetch(callbackUrl))).toBeInstanceOf(Error);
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

  test("an abort while waiting rejects with its reason and frees the port", async () => {
    const port = await freePort();
    const controller = new AbortController();
    const { opened } = options(mockAuth("code"), {
      redirect: { host: "127.0.0.1", port, path: "/callback" },
      signal: controller.signal,
      waiting: () => controller.abort(),
      openUrl: async () => {},
    });
    expect(await rejectionOf(oauthLoopback(opened))).toMatchObject({ name: "AbortError" });
    const again = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() });
    servers.push(again);
    expect(again.port).toBe(port);
  });

  test("a busy fixed port gives its own error", async () => {
    const busy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    servers.push(busy);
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
