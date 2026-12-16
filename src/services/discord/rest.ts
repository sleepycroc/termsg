import { AdapterError, type AdapterErrorKind } from "../../core/errors.ts";

export interface Timing {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realTiming: Timing = { now: () => Date.now(), sleep: (ms) => Bun.sleep(ms) };

export interface RestOptions {
  readonly baseUrl: string;
  readonly authorization: string;
  readonly timing: Timing;
}

export type Query = Readonly<Record<string, string | undefined>>;

export interface DiscordRest {
  get(path: string, query?: Query): Promise<unknown>;
  /** A write whose failures are reported as `not_sent` or `uncertain`. */
  post(path: string, body: unknown): Promise<unknown>;
}

type Purpose = "read" | "send";

interface Bucket {
  readonly remaining: number;
  readonly resetAt: number;
}

const MAX_RATE_LIMIT_RETRIES = 3;
const MAJOR_PARAMETERS = new Set(["channels", "guilds", "webhooks"]);

/** Buckets are per route; ids other than the major parameter share one bucket. */
export function routeKey(method: string, path: string): string {
  const segments = path.split("/");
  const route = segments.map((segment, index) =>
    /^\d+$/.test(segment) && !MAJOR_PARAMETERS.has(segments[index - 1] ?? "") ? ":id" : segment,
  );
  return `${method} ${route.join("/")}`;
}

function failureKind(status: number, purpose: Purpose): AdapterErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "permission";
  if (status >= 500) return purpose === "send" ? "uncertain" : "unavailable";
  return purpose === "send" ? "not_sent" : "unavailable";
}

async function readJson(response: Response): Promise<unknown> {
  const raw = await response.text();
  if (raw === "") return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch (error) {
    throw new AdapterError("unavailable", `Discord returned invalid JSON (${response.status})`, {
      cause: error,
    });
  }
}

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null ? Reflect.get(body, key) : undefined;
}

function retryAfterMs(body: unknown, headers: Headers): number {
  const fromBody = field(body, "retry_after");
  const seconds = typeof fromBody === "number" ? fromBody : Number(headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000;
}

export function createDiscordRest(options: RestOptions): DiscordRest {
  const { timing } = options;
  const buckets = new Map<string, Bucket>();
  const queues = new Map<string, Promise<unknown>>();
  let globalResetAt = 0;

  const waitForCapacity = async (key: string) => {
    const bucket = buckets.get(key);
    const resetAt = Math.max(globalResetAt, bucket?.remaining === 0 ? bucket.resetAt : 0);
    const wait = resetAt - timing.now();
    if (wait > 0) await timing.sleep(wait);
  };

  const remember = (key: string, headers: Headers) => {
    const remaining = headers.get("x-ratelimit-remaining");
    const resetAfter = headers.get("x-ratelimit-reset-after");
    if (remaining === null || resetAfter === null) return;
    buckets.set(key, {
      remaining: Number(remaining),
      resetAt: timing.now() + Number(resetAfter) * 1000,
    });
  };

  const attempt = async (key: string, url: URL, init: RequestInit, purpose: Purpose) => {
    for (let retry = 0; ; retry += 1) {
      await waitForCapacity(key);
      let response: Response;
      try {
        response = await fetch(url, init);
      } catch (error) {
        const kind = purpose === "send" ? "uncertain" : "network";
        throw new AdapterError(kind, `could not reach Discord: ${String(error)}`, { cause: error });
      }
      remember(key, response.headers);
      const body = await readJson(response);
      if (response.ok) return body;
      if (response.status === 429) {
        const wait = retryAfterMs(body, response.headers);
        if (field(body, "global") === true) globalResetAt = timing.now() + wait;
        if (retry >= MAX_RATE_LIMIT_RETRIES) {
          throw new AdapterError("rate_limited", `Discord kept rate limiting ${key}`);
        }
        await timing.sleep(wait);
        continue;
      }
      const detail = field(body, "message");
      throw new AdapterError(
        failureKind(response.status, purpose),
        `Discord ${key} failed with ${response.status}${typeof detail === "string" ? `: ${detail}` : ""}`,
      );
    }
  };

  const request = (method: "GET" | "POST", path: string, query: Query, body: unknown) => {
    const key = routeKey(method, path);
    const url = new URL(`${options.baseUrl}${path}`);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, value);
    }
    const headers: Record<string, string> = { Authorization: options.authorization };
    const init: RequestInit =
      body === undefined
        ? { method, headers }
        : {
            method,
            headers: { ...headers, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          };
    const run = () => attempt(key, url, init, method === "POST" ? "send" : "read");
    const result = (queues.get(key) ?? Promise.resolve()).then(run);
    queues.set(
      key,
      result.catch(() => undefined),
    );
    return result;
  };

  return {
    get: (path, query = {}) => request("GET", path, query, undefined),
    post: (path, body) => request("POST", path, {}, body),
  };
}
