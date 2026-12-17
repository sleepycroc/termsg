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

/** A server the login started, with the force flag of every stop it received. */
export interface RecordedServer {
  readonly hostname: string;
  readonly port: number;
  readonly stops: boolean[];
}

/** A server on `hostname:port` that was stopped exactly once, with `force`. */
export const stopped = (hostname: string, port: number, force: boolean): RecordedServer => ({
  hostname,
  port,
  stops: [force],
});

/** Settles on a later macrotask, so a stop the login forgets to await is still open when it settles. */
const macrotask = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The first port a fake invents for a port 0 bind; each later one adds 1. */
const INVENTED_PORT = 50_000;

/**
 * Records every bind the login attempts and every server it starts. Where `fails` says so the bind
 * throws Bun's listen error. By default no socket opens and port 0 gets an invented port; `real`
 * wraps `Bun.serve` for tests whose browser must connect, which always bind port 0. A server leaves
 * `open` only once its stop has resolved.
 */
export function recordingListen(
  fails: (hostname: string, port: number) => boolean = () => false,
  { real = false } = {},
) {
  const calls: [string, number][] = [];
  const servers: RecordedServer[] = [];
  const open = new Set<RecordedServer>();
  let invented = INVENTED_PORT;
  const listen: Listen = (hostname, port, fetch) => {
    calls.push([hostname, port]);
    if (fails(hostname, port)) throw bunListenError(port);
    const server = real ? track(Bun.serve({ hostname, port, fetch })) : undefined;
    const given = server === undefined ? (port === 0 ? invented++ : port) : portOf(server);
    const recorded: RecordedServer = { hostname, port: given, stops: [] };
    servers.push(recorded);
    open.add(recorded);
    return {
      port: given,
      stop: async (force) => {
        recorded.stops.push(force);
        await (server === undefined ? macrotask() : server.stop(force));
        open.delete(recorded);
      },
    };
  };
  return { listen, calls, servers, open };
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
