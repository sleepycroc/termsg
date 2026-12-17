import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { IG_PROFILE, profileHeaders, type IgSession } from "./profile.ts";
import { isRecord, stringField, type JsonObject } from "./wire.ts";

const REQUEST_TIMEOUT_MS = 20_000;

const AUTH_FAILURES: ReadonlySet<string> = new Set([
  "login_required",
  "checkpoint_required",
  "challenge_required",
]);
const SLOW_DOWN_FAILURES: ReadonlySet<string> = new Set(["feedback_required", "rate_limited"]);

export type Fetch = (request: Request) => Promise<Response>;

export type IgParams = Readonly<Record<string, string | number>>;

export interface IgClient {
  get(path: string, query?: IgParams): Promise<JsonObject>;
  post(path: string, form: IgParams): Promise<JsonObject>;
}

function encode(params: IgParams): URLSearchParams {
  return new URLSearchParams(
    Object.entries(params).map(([key, value]): [string, string] => [key, String(value)]),
  );
}

async function exchange(fetcher: Fetch, request: Request): Promise<Response> {
  try {
    return await fetcher(request);
  } catch (error) {
    throw new AdapterError("network", `Instagram could not be reached: ${String(error)}`, {
      cause: error,
    });
  }
}

async function jsonBody(response: Response): Promise<JsonObject | undefined> {
  const body: unknown = await response.json().catch(() => undefined);
  return isRecord(body) ? body : undefined;
}

function failureOf(body: JsonObject | undefined): string {
  if (body === undefined) return "no JSON body";
  return stringField(body, "error_type") ?? stringField(body, "message") ?? "unknown failure";
}

function classify(path: string, response: Response, body: JsonObject | undefined): AdapterError {
  const failure = failureOf(body);
  const message = body === undefined ? undefined : stringField(body, "message");
  const codes = [failure, message ?? ""];
  if (codes.some((code) => AUTH_FAILURES.has(code))) {
    return new AdapterError(
      "auth",
      `Instagram rejected the session (${codes.find((code) => AUTH_FAILURES.has(code))}); reconnect Instagram with fresh browser cookies`,
    );
  }
  if (response.status === 429 || codes.some((code) => SLOW_DOWN_FAILURES.has(code))) {
    return new AdapterError("rate_limited", `Instagram asked termsg to slow down (${failure})`);
  }
  if (response.status >= 500 || body === undefined) {
    return new AdapterError("network", `Instagram ${path} answered HTTP ${response.status}`);
  }
  return new AdapterError(
    "unavailable",
    `Instagram ${path} answered HTTP ${response.status}: ${message ?? failure}`,
  );
}

/** The session with the `csrftoken` and `rur` a response set, and the credentials that changed. */
function rotated(
  session: IgSession,
  response: Response,
): { readonly session: IgSession; readonly update: Credentials } | undefined {
  const set = new Map(
    response.headers.getSetCookie().map((line): [string, string] => {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
    }),
  );
  const csrftoken = set.get("csrftoken") ?? "";
  const rur = set.get("rur") ?? "";
  const update: Record<string, string> = {};
  let next = session;
  if (csrftoken !== "" && csrftoken !== session.csrftoken) {
    next = { ...next, csrftoken };
    update["csrftoken"] = csrftoken;
  }
  if (rur !== "" && rur !== session.device["rur"]) {
    next = { ...next, device: { ...next.device, rur } };
    update["deviceCookies"] = JSON.stringify(next.device);
  }
  return next === session ? undefined : { session: next, update };
}

/**
 * A Direct v2 client for one session. It never retries: polling backs off on
 * `rate_limited`, and a send must never be repeated automatically. A response that rotates
 * `csrftoken` or `rur` changes the next requests and is reported to `onRotate`.
 */
export function igClient(
  session: IgSession,
  fetcher: Fetch,
  onRotate?: (update: Credentials) => void,
): IgClient {
  let current = session;

  const call = async (path: string, init: RequestInit): Promise<JsonObject> => {
    const url = new URL(path, IG_PROFILE.origin);
    const response = await exchange(
      fetcher,
      new Request(url.href, {
        ...init,
        headers: profileHeaders(current),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
    const rotation = rotated(current, response);
    if (rotation !== undefined) {
      current = rotation.session;
      onRotate?.(rotation.update);
    }
    const body = await jsonBody(response);
    if (response.ok && body !== undefined && body["status"] === "ok") return body;
    throw classify(url.pathname, response, body);
  };

  return {
    get: (path, query = {}) => {
      const search = encode(query).toString();
      return call(search === "" ? path : `${path}?${search}`, { method: "GET" });
    },
    post: (path, form) => call(path, { method: "POST", body: encode(form) }),
  };
}
