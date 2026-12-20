import type { Server } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdapterContext } from "../../core/adapter.ts";
import type { AdapterEvent } from "../../core/types.ts";
import { DEFAULT_INSTAGRAM_OPTIONS, type InstagramOptions } from "./adapter.ts";
import type { Fetch } from "./api.ts";
import type { Wait } from "./poller.ts";

export const COOKIES = { sessionid: "111%3Aabc%3A9", csrftoken: "csrf-xyz", ds_user_id: "111" };

export interface RecordedRequest {
  readonly method: string;
  /** The URL the adapter asked for, before the mock rerouted it. */
  readonly target: URL;
  readonly headers: Headers;
  readonly query: Readonly<Record<string, string>>;
  readonly form: Readonly<Record<string, string>>;
  readonly cookieNames: readonly string[];
}

const SECRET_HEADERS = new Set(["cookie", "x-csrftoken", "x-fb-lsd", "x-ig-www-claim", "x-mid"]);

/** One request as the mock log shows it: every header (secret ones masked) and the cookie names. */
export function requestLog(r: RecordedRequest): string {
  const name = r.form["fb_api_req_friendly_name"];
  const headers = [...r.headers]
    .filter(([key]) => !["host", "connection", "content-length"].includes(key))
    .map(([key, value]) => `    ${key}: ${SECRET_HEADERS.has(key) ? "[masked]" : value}`);
  return [
    `${r.method} ${r.target.host}${r.target.pathname}${name === undefined ? "" : ` ${name}`}`,
    `    cookie names: ${r.cookieNames.join(", ")}`,
    ...headers,
  ].join("\n");
}

type Reply = Response | Readonly<Record<string, unknown>>;

const WEB_APP_ID = "936619743392459";
const MISMATCH = { message: "useragent mismatch", status: "fail" } as const;

/** The mobile host takes only the app's UA and never the web app id, as Instagram does. */
function refused({ target, headers }: RecordedRequest): boolean {
  const appUa = (headers.get("user-agent") ?? "").startsWith("Instagram ");
  const appId = headers.get("x-ig-app-id");
  return target.hostname === "i.instagram.com" && (!appUa || appId === WEB_APP_ID);
}

/** What www answered the owner for `/api/v1/direct_v2/inbox/`, which exists only on the mobile host. */
export const NOT_FOUND_PAGE =
  '<!DOCTYPE html><html lang="en" class="no-js not-logged-in"><head><title>Page not found • Instagram</title></head><body></body></html>';

const missingOnWww = ({ target }: RecordedRequest): boolean =>
  target.hostname === "www.instagram.com" && target.pathname.startsWith("/api/v1/direct_v2/");
type Handler = (request: RecordedRequest) => Reply;

interface PendingWait {
  readonly ms: number;
  readonly release: () => void;
}

/** Hands out each poll delay as it is requested, so a test releases ticks one at a time. */
export class Waits {
  private readonly pending: PendingWait[] = [];
  private watchers: { readonly ms: number; readonly notify: () => void }[] = [];

  readonly wait: Wait = (ms, signal) =>
    new Promise((resolve) => {
      const entry = { ms, release: () => resolve() };
      signal.addEventListener(
        "abort",
        () => {
          const at = this.pending.indexOf(entry);
          if (at >= 0) this.pending.splice(at, 1);
          resolve();
        },
        { once: true },
      );
      this.pending.push(entry);
      const due = this.watchers.filter((watcher) => watcher.ms === ms);
      this.watchers = this.watchers.filter((watcher) => watcher.ms !== ms);
      for (const watcher of due) watcher.notify();
    });

  isPending(ms: number): boolean {
    return this.pending.some((entry) => entry.ms === ms);
  }

  /** Resolves once a delay of exactly `ms` is requested, without consuming it. */
  requested(ms: number): Promise<void> {
    if (this.isPending(ms)) return Promise.resolve();
    return new Promise((notify) => this.watchers.push({ ms, notify }));
  }

  /** Resolves with the release function of the next delay of exactly `ms`. */
  async take(ms: number): Promise<() => void> {
    await this.requested(ms);
    const index = this.pending.findIndex((entry) => entry.ms === ms);
    const [entry] = this.pending.splice(index, 1);
    if (entry === undefined) throw new Error(`no pending wait of ${ms} ms`);
    return entry.release;
  }

  /** Lets one tick of the `ms` loop run and resolves when that loop waits again. */
  async tick(ms: number): Promise<void> {
    (await this.take(ms))();
    await this.requested(ms);
  }
}

export interface InstagramMock {
  readonly requests: RecordedRequest[];
  readonly waits: Waits;
  handle(method: string, path: string, handler: Handler): void;
  requestsTo(path: string): RecordedRequest[];
  /** Sends a request for an Instagram host to the mock instead. */
  readonly fetch: Fetch;
  readonly options: InstagramOptions;
  stop(): Promise<void>;
}

export function startInstagramMock(): InstagramMock {
  const handlers = new Map<string, Handler>();
  const requests: RecordedRequest[] = [];
  const waits = new Waits();
  const server: Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const target = new URL(request.headers.get("x-mock-target") ?? request.url);
      const headers = new Headers(request.headers);
      headers.delete("x-mock-target");
      const form =
        request.method === "POST"
          ? Object.fromEntries(new URLSearchParams(await request.text()))
          : {};
      const query = Object.fromEntries(target.searchParams);
      const cookieNames = (headers.get("cookie") ?? "")
        .split(";")
        .map((pair) => pair.split("=")[0]?.trim() ?? "")
        .filter((name) => name !== "");
      const recorded = { method: request.method, target, headers, query, form, cookieNames };
      requests.push(recorded);
      if (refused(recorded)) return Response.json(MISMATCH, { status: 400 });
      if (missingOnWww(recorded)) {
        return new Response(NOT_FOUND_PAGE, {
          status: 404,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      const reply = handlers.get(`${request.method} ${target.pathname}`)?.(recorded) ?? {
        status: "fail",
        message: "no mock handler",
      };
      return reply instanceof Response ? reply : Response.json(reply);
    },
  });

  const reroute = async (request: Request): Promise<Response> => {
    const target = new URL(request.url);
    const headers = new Headers(request.headers);
    headers.set("x-mock-target", target.href);
    const body = request.method === "POST" ? await request.text() : null;
    return fetch(new URL(target.pathname + target.search, server.url).href, {
      method: request.method,
      headers,
      body,
      redirect: request.redirect,
    });
  };

  return {
    requests,
    waits,
    handle: (method, path, handler) => handlers.set(`${method} ${path}`, handler),
    requestsTo: (path) => requests.filter((r) => r.target.pathname === path),
    fetch: reroute,
    options: {
      inbox: DEFAULT_INSTAGRAM_OPTIONS.inbox,
      thread: DEFAULT_INSTAGRAM_OPTIONS.thread,
      restFetch: reroute,
      webFetch: { kind: "bun", fetch: reroute },
      wait: waits.wait,
      random: () => 0,
    },
    stop: () => server.stop(true),
  };
}

export async function tempContext(): Promise<AdapterContext & { cleanup(): Promise<void> }> {
  const stateDir = await mkdtemp(join(tmpdir(), "termsg-ig-"));
  return {
    credentials: COOKIES,
    stateDir,
    log: () => undefined,
    oauth: {},
    saveCredentials: async () => {},
    cleanup: () => rm(stateDir, { recursive: true, force: true }),
  };
}

export function eventLog(): {
  readonly seen: AdapterEvent[];
  readonly listener: (event: AdapterEvent) => void;
} {
  const seen: AdapterEvent[] = [];
  return { seen, listener: (event) => seen.push(event) };
}

export interface FakeItem {
  readonly id: string;
  readonly user: string;
  readonly second: number;
  readonly type?: string;
  readonly text?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export function item(fake: FakeItem): Readonly<Record<string, unknown>> {
  return {
    item_id: fake.id,
    user_id: Number(fake.user),
    timestamp: String(fake.second * 1_000_000),
    item_type: fake.type ?? "text",
    ...(fake.text === undefined ? {} : { text: fake.text }),
    ...fake.extra,
  };
}

/** Items are given oldest first and sent newest first, as Instagram does. */
export function thread(
  id: string,
  items: readonly FakeItem[],
  more: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    thread_id: id,
    thread_title: `title-${id}`,
    users: [{ pk: 222, username: "bob", full_name: "Bob Kim" }],
    items: items.map(item).toReversed(),
    has_older: false,
    ...more,
  };
}

export function inbox(
  threads: readonly Readonly<Record<string, unknown>>[],
  more: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> {
  return {
    status: "ok",
    viewer: { pk: 111, username: "owner.ig" },
    inbox: { threads, has_older: false, ...more },
  };
}
