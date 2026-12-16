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
  handle(method: string, handler: Handler): void;
  callsTo(method: string): RecordedCall[];
  options(pollIntervalMs?: number): SlackOptions;
  stop(): Promise<void>;
}

export function startSlackMock(): SlackMock {
  const handlers = new Map<string, Handler>();
  const calls: RecordedCall[] = [];
  const connections = new Signal<ServerWebSocket>();
  const acks = new Signal<string>();
  const sleeps: number[] = [];

  const server: Server<undefined> = Bun.serve({
    port: 0,
    async fetch(request, srv) {
      const path = new URL(request.url).pathname;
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
    handle: (method, handler) => handlers.set(method, handler),
    callsTo: (method) => calls.filter((c) => c.method === method),
    options: (pollIntervalMs = 60_000) => ({
      baseUrl: new URL("/api/", server.url).href,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      pollIntervalMs,
    }),
    stop: () => server.stop(true),
  };
}

export function context(credentials: Readonly<Record<string, string>>): AdapterContext {
  return { credentials, stateDir: "/nonexistent", log: () => undefined };
}

export function events(): {
  readonly listener: (event: AdapterEvent) => void;
  readonly next: () => Promise<AdapterEvent>;
} {
  const signal = new Signal<AdapterEvent>();
  return { listener: (event) => signal.push(event), next: () => signal.next() };
}
