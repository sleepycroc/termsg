import type { Server, ServerWebSocket } from "bun";
import type { AdapterContext } from "../../core/adapter.ts";
import type { AdapterEvent } from "../../core/types.ts";
import type { SlackOptions } from "./config.ts";

export interface RecordedCall {
  readonly method: string;
  readonly authorization: string | null;
  readonly cookie: string | null;
  readonly userAgent: string | null;
  readonly params: Readonly<Record<string, string>>;
}

type Reply = Response | Readonly<Record<string, unknown>>;
type Handler = (params: Readonly<Record<string, string>>) => Reply;
/** Answers a path outside `/api/` (a magic link, a sign-in page). */
type Route = (request: Request) => Response;

class Signal<T> {
  private readonly queued: T[] = [];
  private readonly waiting: ((value: T) => void)[] = [];

  push(value: T): void {
    const waiter = this.waiting.shift();
    if (waiter === undefined) this.queued.push(value);
    else waiter(value);
  }

  next(): Promise<T> {
    const value = this.queued.shift();
    if (value !== undefined) return Promise.resolve(value);
    return new Promise((resolve) => this.waiting.push(resolve));
  }
}

export interface SlackMock {
  readonly calls: RecordedCall[];
  readonly socketUrl: string;
  /** The mock's root, `http://127.0.0.1:<port>/`. */
  readonly root: string;
  readonly connections: Signal<ServerWebSocket>;
  /** The headers of every WebSocket upgrade, in order. */
  readonly upgrades: Headers[];
  /** Every frame a client sent on a socket, parsed. */
  readonly frames: Signal<Readonly<Record<string, unknown>>>;
  readonly acks: Signal<string>;
  readonly sleeps: number[];
  /** Every authorize URL a browser opened; each redirects back with `MOCK_CODE`. */
  readonly authorizes: URL[];
  handle(method: string, handler: Handler): void;
  route(path: string, route: Route): void;
  callsTo(method: string): RecordedCall[];
  options(): SlackOptions;
  /** Runs one poll tick of a subscribed adapter and waits for it. */
  poll(): Promise<void>;
  /** Runs one RTM ping tick and waits for it. */
  ping(): Promise<void>;
  stop(): Promise<void>;
}

export const MOCK_CODE = "mock-code";

/** Stands in for the owner's browser: opens `url` and follows the redirects, as after approving. */
export async function browse(url: string): Promise<void> {
  await (await fetch(url)).text();
}

/**
 * Holds one port on both loopback addresses, as `localhost` binds whichever of `::1` and
 * `127.0.0.1` is free. `release` frees it.
 */
export function occupyLoopbackPort(): { readonly port: number; release(): Promise<void> } {
  const ipv4 = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = ipv4.port ?? 0;
  const ipv6 = Bun.serve({ hostname: "::1", port, fetch: () => new Response() });
  return {
    port,
    release: async () => {
      await Promise.all([ipv4.stop(true), ipv6.stop(true)]);
    },
  };
}

function approve(url: URL): Response {
  const back = new URL(url.searchParams.get("redirect_uri") ?? "");
  back.searchParams.set("code", MOCK_CODE);
  back.searchParams.set("state", url.searchParams.get("state") ?? "");
  return Response.redirect(back.href, 302);
}

/** The query and the form (urlencoded or multipart) of `request`, as strings. */
async function paramsOf(request: Request, url: URL): Promise<Record<string, string>> {
  const params: Record<string, string> = Object.fromEntries(url.searchParams);
  if (request.method !== "POST") return params;
  if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    for (const [key, value] of await request.formData())
      params[key] = typeof value === "string" ? value : value.name;
    return params;
  }
  return { ...params, ...Object.fromEntries(new URLSearchParams(await request.text())) };
}

function ticker(
  set: (tick: (() => Promise<void>) | undefined) => void,
): SlackOptions["pollTicker"] {
  return (tick) => {
    set(tick);
    return () => set(undefined);
  };
}

export function startSlackMock(): SlackMock {
  const handlers = new Map<string, Handler>();
  const routes = new Map<string, Route>();
  const calls: RecordedCall[] = [];
  const connections = new Signal<ServerWebSocket>();
  const upgrades: Headers[] = [];
  const frames = new Signal<Readonly<Record<string, unknown>>>();
  const acks = new Signal<string>();
  const sleeps: number[] = [];
  const authorizes: URL[] = [];
  let pollTick: (() => Promise<void>) | undefined;
  let pingTick: (() => Promise<void>) | undefined;

  const server: Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, srv) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (path === "/oauth/v2/authorize") {
        authorizes.push(url);
        return approve(url);
      }
      if (path === "/socket") {
        upgrades.push(request.headers);
        return srv.upgrade(request) ? undefined : new Response("upgrade failed", { status: 400 });
      }
      const route = routes.get(path);
      if (route !== undefined) return route(request);
      const method = path.replace(/^\/api\//, "");
      const params = await paramsOf(request, url);
      calls.push({
        method,
        authorization: request.headers.get("authorization"),
        cookie: request.headers.get("cookie"),
        userAgent: request.headers.get("user-agent"),
        params,
      });
      const reply = handlers.get(method)?.(params) ?? { ok: false, error: "unknown_method" };
      return reply instanceof Response ? reply : Response.json(reply);
    },
    websocket: {
      open(ws) {
        connections.push(ws);
      },
      message(_ws, data) {
        const frame: unknown = JSON.parse(String(data));
        if (typeof frame !== "object" || frame === null) return;
        frames.push({ ...frame });
        if ("envelope_id" in frame) acks.push(String(frame.envelope_id));
      },
    },
  });

  return {
    calls,
    socketUrl: `ws://${server.hostname}:${server.port}/socket`,
    root: server.url.href,
    connections,
    upgrades,
    frames,
    acks,
    sleeps,
    authorizes,
    handle: (method, handler) => handlers.set(method, handler),
    route: (path, route) => routes.set(path, route),
    callsTo: (method) => calls.filter((c) => c.method === method),
    options: () => ({
      baseUrl: new URL("/api/", server.url).href,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      pollTicker: ticker((tick) => {
        pollTick = tick;
      }),
      pingTicker: ticker((tick) => {
        pingTick = tick;
      }),
      loginPort: 0,
      appBaseUrl: server.url.href,
      signinUrl: new URL("/signin", server.url).href,
    }),
    poll: () => {
      if (pollTick === undefined) throw new Error("polling is not running");
      return pollTick();
    },
    ping: () => {
      if (pingTick === undefined) throw new Error("RTM pings are not running");
      return pingTick();
    },
    stop: () => server.stop(true),
  };
}

export function context(credentials: Readonly<Record<string, string>>): AdapterContext {
  return {
    credentials,
    stateDir: "/nonexistent",
    log: () => undefined,
    oauth: {},
    saveCredentials: async () => {},
  };
}

export function events(): {
  readonly listener: (event: AdapterEvent) => void;
  readonly next: () => Promise<AdapterEvent>;
} {
  const signal = new Signal<AdapterEvent>();
  return { listener: (event) => signal.push(event), next: () => signal.next() };
}
