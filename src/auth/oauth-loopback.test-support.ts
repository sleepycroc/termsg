import type { Listen, LoopbackOptions } from "./oauth-loopback.ts";

export const CODE = "auth-code-789";

type Answer = "code" | "wrong-state" | "denied";

interface Stoppable {
  stop(force: boolean): Promise<void>;
}

const tracked: Stoppable[] = [];

/** Stops `server` in `stopTracked`, so a failing test leaves no port bound. */
export function track<T extends Stoppable>(server: T): T {
  tracked.push(server);
  return server;
}

export async function stopTracked(): Promise<void> {
  await Promise.all(tracked.splice(0).map((server) => server.stop(true)));
}

export function portOf(server: { readonly port: number | undefined }): number {
  if (server.port === undefined) throw new Error("the test server has no port");
  return server.port;
}

export const serveOn = (hostname: string, port: number) =>
  track(Bun.serve({ hostname, port, fetch: () => new Response() }));

/** Throws, failing the test, unless `port` binds on both 127.0.0.1 and ::1 again. */
export async function bindBoth(port: number): Promise<void> {
  const held = [serveOn("127.0.0.1", port), serveOn("::1", port)];
  await Promise.all(held.map((server) => server.stop(true)));
  if (held.some((server) => server.port !== port)) throw new Error(`${port} did not bind twice`);
}

export const redirectPort = (url: string) =>
  Number(new URL(new URL(url).searchParams.get("redirect_uri") ?? "").port);

export const localhost = (port: number) => ({
  host: "localhost" as const,
  port,
  path: "/callback",
});

/** What Bun 1.4 throws for a busy port and for an address it lacks alike (evidence/pr-58). */
const bunListenError = (port: number) =>
  Object.assign(new Error(`Failed to start server. Is port ${port} in use?`), {
    code: "EADDRINUSE",
    errno: 0,
    syscall: "listen",
  });

/** `Bun.serve` except where `fails` says to throw; records every bind and which stay open. */
export function injectedListen(fails: (hostname: string, port: number) => boolean) {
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

/** An authorization server on 127.0.0.1 that redirects back at once and issues a token. */
export function mockAuth(answer: Answer) {
  const authorized: URLSearchParams[] = [];
  const exchanged: URLSearchParams[] = [];
  const server = track(
    Bun.serve({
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
    }),
  );
  return { authorized, exchanged, url: (path: string) => new URL(path, server.url).href };
}

/** A port that was free a moment ago. */
export async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = portOf(probe);
  await probe.stop(true);
  return port;
}

export function options(
  auth: ReturnType<typeof mockAuth>,
  overrides: Partial<LoopbackOptions> = {},
) {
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
