import { AdapterError } from "../../core/errors.ts";
import { isRecord, type JsonObject } from "./wire.ts";

const MAX_REDIRECTS = 10;
const REQUEST_TIMEOUT_MS = 30_000;

interface JarCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  /** Set without a `Domain` attribute: only its own host gets it back. */
  readonly hostOnly: boolean;
}

const domainMatches = (host: string, domain: string) =>
  host === domain || host.endsWith(`.${domain}`);

function attributes(parts: readonly string[]): ReadonlyMap<string, string> {
  return new Map(
    parts.map((part) => {
      const eq = part.indexOf("=");
      const name = (eq < 0 ? part : part.slice(0, eq)).trim().toLowerCase();
      return [name, eq < 0 ? "" : part.slice(eq + 1).trim()];
    }),
  );
}

function expired(attrs: ReadonlyMap<string, string>): boolean {
  const maxAge = attrs.get("max-age");
  if (maxAge !== undefined && maxAge !== "") return Number(maxAge) <= 0;
  const expires = attrs.get("expires");
  return expires !== undefined && Date.parse(expires) <= Date.now();
}

/**
 * The cookies of one login (RFC 6265 domain matching; paths and `Secure` are not tracked, as every
 * call goes to the same few Slack hosts). Values are kept exactly as Slack set them.
 */
export class CookieJar {
  private readonly cookies = new Map<string, JarCookie>();

  store(url: URL, response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const [pair = "", ...rest] = line.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      const attrs = attributes(rest);
      const declared = attrs.get("domain")?.replace(/^\./, "").toLowerCase() ?? "";
      if (declared !== "" && !domainMatches(url.hostname, declared)) continue;
      const domain = declared === "" ? url.hostname : declared;
      const key = `${name};${domain}`;
      if (value === "" || expired(attrs)) this.cookies.delete(key);
      else this.cookies.set(key, { name, value, domain, hostOnly: declared === "" });
    }
  }

  private matching(host: string): JarCookie[] {
    return [...this.cookies.values()].filter((cookie) =>
      cookie.hostOnly ? host === cookie.domain : domainMatches(host, cookie.domain),
    );
  }

  header(url: URL): string | undefined {
    const pairs = this.matching(url.hostname).map((cookie) => `${cookie.name}=${cookie.value}`);
    return pairs.length === 0 ? undefined : pairs.join("; ");
  }

  value(name: string, host: string): string | undefined {
    return this.matching(host).find((cookie) => cookie.name === name)?.value;
  }
}

export interface LoginHttpOptions {
  readonly api: string;
  readonly userAgent: string;
  readonly signal: AbortSignal;
}

/** The HTTP side of the email login: one cookie jar and one User-Agent for every request. */
export interface LoginHttp {
  /** Posts `fields` as a multipart form to `<api><method>`; the body is returned whether or not `ok`. */
  post(
    method: string,
    fields: Readonly<Record<string, string>>,
    reason?: string,
  ): Promise<JsonObject>;
  /** GETs `url`, following redirects; returns the last page's text. */
  get(url: string): Promise<string>;
  /** A cookie the jar holds for the Web API's host (`d` for `.slack.com`). */
  cookie(name: string): string | undefined;
}

/** The request id the web client sends (`noversion-<seconds>.<millis>`). */
const requestId = (now: number) => `noversion-${Math.floor(now / 1000)}.${now % 1000}`;

export function loginHttp(options: LoginHttpOptions): LoginHttp {
  const jar = new CookieJar();
  const send = async (url: URL, init: { method: string; body?: FormData }): Promise<Response> => {
    const cookie = jar.header(url);
    const headers = {
      "user-agent": options.userAgent,
      ...(cookie === undefined ? {} : { cookie }),
    };
    let response: Response;
    try {
      response = await fetch(url, {
        ...init,
        headers,
        redirect: "manual",
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
    } catch (error) {
      options.signal.throwIfAborted();
      throw new AdapterError("network", `Slack could not be reached: ${String(error)}`, {
        cause: error,
      });
    }
    jar.store(url, response);
    return response;
  };
  return {
    async post(method, fields, reason) {
      const url = new URL(method, options.api);
      url.searchParams.set("_x_id", requestId(Date.now()));
      const form = new FormData();
      for (const [key, value] of Object.entries(fields)) form.append(key, value);
      if (reason !== undefined) form.append("_x_reason", reason);
      const response = await send(url, { method: "POST", body: form });
      const body: unknown = await response.json().catch(() => undefined);
      if (!isRecord(body)) {
        throw new AdapterError("network", `Slack ${method} answered HTTP ${response.status}`);
      }
      return body;
    },
    async get(start) {
      let url = new URL(start);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const response = await send(url, { method: "GET" });
        const location = response.headers.get("location");
        if (response.status < 300 || response.status >= 400 || location === null) {
          if (!response.ok) {
            throw new AdapterError(
              "network",
              `Slack ${url.pathname} answered HTTP ${response.status}`,
            );
          }
          return response.text();
        }
        await response.body?.cancel();
        url = new URL(location, url);
      }
      throw new AdapterError("network", "Slack redirected the login too many times");
    },
    cookie: (name) => jar.value(name, new URL(options.api).hostname),
  };
}

/** `body` when Slack answered `ok`, else an `auth` error naming its code (`rate_limited` for ratelimited). */
export function okBody(method: string, body: JsonObject): JsonObject {
  if (body["ok"] === true) return body;
  const code = typeof body["error"] === "string" ? body["error"] : "unknown_error";
  throw new AdapterError(
    code === "ratelimited" ? "rate_limited" : "auth",
    `Slack ${method} failed: ${code}`,
  );
}
