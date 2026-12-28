import type { ImportSystem } from "../../auth/app-import/system.ts";
import type { CookieLoginOptions } from "../../auth/cookie-login.ts";
import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { SLACK_API_BASE_URL, type SlackApiOptions, type SlackAuth } from "./api.ts";

const POLL_INTERVAL_MS = 5000;
/** The legacy RTM guide asks for a ping every few seconds when the socket is idle. */
const PING_INTERVAL_MS = 10_000;
/** The fixed callback port; Slack only redirects to the URL registered in the app manifest. */
export const SLACK_LOGIN_PORT = 47615;

/** Runs `tick` repeatedly until the returned stop function runs. */
export type PollTicker = (tick: () => Promise<void>) => () => void;

export interface SlackOptions extends SlackApiOptions {
  /** Drives polling of the open chat when no app token enables Socket Mode. */
  readonly pollTicker: PollTicker;
  /** Sends an RTM ping on every tick; a ping still unanswered at the next tick reconnects. */
  readonly pingTicker: PollTicker;
  /** Where the OAuth login listens for Slack's redirect; tests use `0` for a free port. */
  readonly loginPort: number;
  /** The web client root serving `api/auth.loginMagicBulk`; tests point it at a local mock. */
  readonly appBaseUrl: string;
  /** The page the browser login opens; its host names the `d` cookie's domain. */
  readonly signinUrl: string;
  /** Tests and QA only: a fake or headless browser for the browser login. */
  readonly browser?: Partial<Pick<CookieLoginOptions<unknown>, "launch" | "tick">>;
  /** Tests and QA only: a fake OS for the desktop/browser import login. */
  readonly importSystem?: ImportSystem;
}

/** Ticks every `ms` and skips a tick while the previous one is still running. */
function intervalTicker(ms: number): PollTicker {
  return (tick) => {
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void tick().finally(() => {
        busy = false;
      });
    }, ms);
    return () => clearInterval(timer);
  };
}

export const DEFAULT_SLACK_OPTIONS: SlackOptions = {
  baseUrl: SLACK_API_BASE_URL,
  sleep: (ms) => Bun.sleep(ms),
  pollTicker: intervalTicker(POLL_INTERVAL_MS),
  pingTicker: intervalTicker(PING_INTERVAL_MS),
  loginPort: SLACK_LOGIN_PORT,
  appBaseUrl: "https://app.slack.com/",
  signinUrl: "https://slack.com/signin",
};

/** Either an OAuth user token (with the optional app token), or a session from a login. */
export type SlackTokens =
  | { readonly kind: "user"; readonly userToken: string; readonly appToken?: string }
  | {
      readonly kind: "session";
      readonly sessionToken: string;
      readonly sessionCookie: string;
      readonly userAgent: string;
    };

function value(credentials: Credentials, key: string): string | undefined {
  const text = credentials[key]?.trim() ?? "";
  return text === "" ? undefined : text;
}

function token(credentials: Credentials, key: string, prefix: string): string | undefined {
  const text = value(credentials, key);
  if (text !== undefined && !text.startsWith(prefix)) {
    throw new AdapterError("auth", `the Slack ${key} must start with ${prefix}`);
  }
  return text;
}

function sessionOf(credentials: Credentials, sessionToken: string): SlackTokens {
  const sessionCookie = value(credentials, "sessionCookie");
  const userAgent = value(credentials, "userAgent");
  if (sessionCookie === undefined || userAgent === undefined) {
    throw new AdapterError(
      "auth",
      "the Slack session needs its sessionCookie (d) and userAgent; run /연결 슬랙 again",
    );
  }
  return { kind: "session", sessionToken, sessionCookie, userAgent };
}

/** The one token set a config holds: `xoxp` (+ optional `xapp`), or `xoxc` + `d` + UA. */
export function slackTokens(credentials: Credentials): SlackTokens {
  const userToken = token(credentials, "userToken", "xoxp-");
  const appToken = token(credentials, "appToken", "xapp-");
  const sessionToken = token(credentials, "sessionToken", "xoxc-");
  if (sessionToken !== undefined) {
    if (userToken !== undefined || appToken !== undefined) {
      throw new AdapterError(
        "auth",
        "the Slack config holds both an app token (xoxp-/xapp-) and a session (xoxc-); run /연결 슬랙 again to keep one",
      );
    }
    return sessionOf(credentials, sessionToken);
  }
  if (userToken === undefined) {
    throw new AdapterError("auth", "the Slack userToken (xoxp-) is missing");
  }
  return appToken === undefined
    ? { kind: "user", userToken }
    : { kind: "user", userToken, appToken };
}

export function authOf(tokens: SlackTokens): SlackAuth {
  return tokens.kind === "user"
    ? { token: tokens.userToken }
    : { token: tokens.sessionToken, cookie: tokens.sessionCookie, userAgent: tokens.userAgent };
}
