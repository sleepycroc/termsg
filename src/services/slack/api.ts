import { AdapterError, type AdapterErrorKind } from "../../core/errors.ts";
import { isRecord, type JsonObject } from "./wire.ts";

export const SLACK_API_BASE_URL = "https://slack.com/api/";

const MAX_RATE_LIMIT_RETRIES = 3;
const DEFAULT_RETRY_AFTER_SECONDS = 1;
const REQUEST_TIMEOUT_MS = 15_000;

export type Sleep = (ms: number) => Promise<void>;

export interface SlackApiOptions {
  /** Web API root ending in `/`; tests point it at a local mock. */
  readonly baseUrl: string;
  readonly sleep: Sleep;
}

export type SlackParams = Readonly<Record<string, string | number | boolean>>;

export type SlackCall = (method: string, params?: SlackParams) => Promise<JsonObject>;

/**
 * Who a call speaks for: an OAuth token alone, or a session token (`xoxc-`) with its `d` cookie and
 * the User-Agent it was issued to; Slack signs a session out when the UA changes.
 */
export interface SlackAuth {
  readonly token: string;
  readonly cookie?: string;
  readonly userAgent?: string;
}

export const RELOGIN_TEXT = "슬랙이 다시 로그인하래요. /연결 슬랙 을 다시 해 주세요";

/** Codes after which only a new login helps. */
const RELOGIN_CODES: ReadonlySet<string> = new Set(["invalid_auth", "token_revoked", "not_authed"]);

const ERROR_KINDS: Readonly<Record<string, AdapterErrorKind>> = {
  invalid_auth: "auth",
  not_authed: "auth",
  account_inactive: "auth",
  token_revoked: "auth",
  token_expired: "auth",
  missing_scope: "permission",
  not_allowed_token_type: "permission",
  no_permission: "permission",
  ratelimited: "rate_limited",
};

export function slackErrorKind(code: string): AdapterErrorKind {
  return ERROR_KINDS[code] ?? "unavailable";
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  return (Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS) * 1000;
}

function formBody(params: SlackParams): URLSearchParams {
  return new URLSearchParams(
    Object.entries(params).map(([key, value]): [string, string] => [key, String(value)]),
  );
}

/** The headers every call of `auth` sends: the bearer token, and a session's cookie and UA. */
export function authHeaders(auth: SlackAuth): Record<string, string> {
  return {
    authorization: `Bearer ${auth.token}`,
    ...(auth.cookie === undefined ? {} : { cookie: `d=${auth.cookie}` }),
    ...(auth.userAgent === undefined ? {} : { "user-agent": auth.userAgent }),
  };
}

async function post(url: string, auth: SlackAuth, params: SlackParams): Promise<Response> {
  try {
    return await fetch(url, {
      method: "POST",
      headers: authHeaders(auth),
      body: formBody(params),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new AdapterError("network", `Slack could not be reached: ${String(error)}`, {
      cause: error,
    });
  }
}

async function parseBody(method: string, response: Response): Promise<JsonObject> {
  if (!response.ok) {
    throw new AdapterError("network", `Slack ${method} answered HTTP ${response.status}`);
  }
  const body = await response.json().catch((error: unknown) => {
    throw new AdapterError("network", `Slack ${method} returned invalid JSON`, { cause: error });
  });
  if (!isRecord(body)) throw new AdapterError("network", `Slack ${method} returned no object`);
  if (body["ok"] === true) return body;
  const code = typeof body["error"] === "string" ? body["error"] : "unknown_error";
  if (RELOGIN_CODES.has(code)) throw new AdapterError("auth", RELOGIN_TEXT);
  throw new AdapterError(slackErrorKind(code), `Slack ${method} failed: ${code}`);
}

/**
 * A minimal Slack Web API client for one token. HTTP 429 is retried after the
 * `Retry-After` delay up to three times, then fails as `rate_limited`. A rejected or revoked
 * token fails as `auth` with `RELOGIN_TEXT`.
 */
export function slackApi(auth: SlackAuth, options: SlackApiOptions): SlackCall {
  return async (method, params = {}) => {
    const url = new URL(method, options.baseUrl).href;
    for (let attempt = 0; ; attempt += 1) {
      const response = await post(url, auth, params);
      if (response.status !== 429) return parseBody(method, response);
      if (attempt === MAX_RATE_LIMIT_RETRIES) {
        throw new AdapterError("rate_limited", `Slack ${method} is still rate limited`);
      }
      await options.sleep(retryAfterMs(response));
    }
  };
}
