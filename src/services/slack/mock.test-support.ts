import type { Server, ServerWebSocket } from "bun";
import type { AdapterContext } from "../../core/adapter.ts";
import type { AdapterEvent } from "../../core/types.ts";
import type { SlackOptions } from "./config.ts";

export interface RecordedCall {
  readonly method: string;
  readonly authorization: string | null;
  readonly params: Readonly<Record<string, string>>;
}

type Reply = Response | Readonly<Record<string, unknown>>;
type Handler = (params: Readonly<Record<string, string>>) => Reply;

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
  readonly connections: Signal<ServerWebSocket>;
  readonly acks: Signal<string>;
  readonly sleeps: number[];
  /** Every authorize URL a browser opened; each redirects back with `MOCK_CODE`. */
  readonly authorizes: URL[];
  handle(method: string, handler: Handler): void;
  callsTo(method: string): RecordedCall[];
  options(): SlackOptions;
  /** Runs one poll tick of a subscribed adapter and waits for it. */
  poll(): Promise<void>;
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

export function startSlackMock(): SlackMock {
  const handlers = new Map<string, Handler>();
  const calls: RecordedCall[] = [];
  const connections = new Signal<ServerWebSocket>();
  const acks = new Signal<string>();
  const sleeps: number[] = [];
  const authorizes: URL[] = [];
  let pollTick: (() => Promise<void>) | undefined;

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
        return srv.upgrade(request) ? undefined : new Response("upgrade failed", { status: 400 });
      }
      const method = path.replace(/^\/api\//, "");
      const params = Object.fromEntries(new URLSearchParams(await request.text()));
      calls.push({ method, authorization: request.headers.get("authorization"), params });
      const reply = handlers.get(method)?.(params) ?? { ok: false, error: "unknown_method" };
      return reply instanceof Response ? reply : Response.json(reply);
    },
    websocket: {
      open(ws) {
        connections.push(ws);
      },
      message(_ws, data) {
        const frame: unknown = JSON.parse(String(data));
        if (typeof frame === "object" && frame !== null && "envelope_id" in frame) {
          acks.push(String(frame.envelope_id));
        }
      },
    },
  });

  return {
    calls,
    socketUrl: `ws://${server.hostname}:${server.port}/socket`,
    connections,
    acks,
    sleeps,
    authorizes,
    handle: (method, handler) => handlers.set(method, handler),
    callsTo: (method) => calls.filter((c) => c.method === method),
    options: () => ({
      baseUrl: new URL("/api/", server.url).href,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      pollTicker: (tick) => {
        pollTick = tick;
        return () => {
          pollTick = undefined;
        };
      },
      loginPort: 0,
    }),
    poll: () => {
      if (pollTick === undefined) throw new Error("polling is not running");
      return pollTick();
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
