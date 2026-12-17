import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { SLACK_API_BASE_URL, type SlackApiOptions } from "./api.ts";

const POLL_INTERVAL_MS = 5000;
/** The fixed callback port; Slack only redirects to the URL registered in the app manifest. */
export const SLACK_LOGIN_PORT = 47615;

/** Runs `tick` repeatedly until the returned stop function runs. */
export type PollTicker = (tick: () => Promise<void>) => () => void;

export interface SlackOptions extends SlackApiOptions {
  /** Drives polling of the open chat when no app token enables Socket Mode. */
  readonly pollTicker: PollTicker;
  /** Where the browser login listens for Slack's redirect; tests use `0` for a free port. */
  readonly loginPort: number;
}

/** Ticks every 5 s and skips a tick while the previous one is still running. */
const intervalPollTicker: PollTicker = (tick) => {
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    void tick().finally(() => {
      busy = false;
    });
  }, POLL_INTERVAL_MS);
  return () => clearInterval(timer);
};

export const DEFAULT_SLACK_OPTIONS: SlackOptions = {
  baseUrl: SLACK_API_BASE_URL,
  sleep: (ms) => Bun.sleep(ms),
  pollTicker: intervalPollTicker,
  loginPort: SLACK_LOGIN_PORT,
};

export interface SlackTokens {
  readonly userToken: string;
  readonly appToken?: string;
}

function token(credentials: Credentials, key: string, prefix: string): string | undefined {
  const value = credentials[key]?.trim() ?? "";
  if (value === "") return undefined;
  if (!value.startsWith(prefix)) {
    throw new AdapterError("auth", `the Slack ${key} must start with ${prefix}`);
  }
  return value;
}

export function slackTokens(credentials: Credentials): SlackTokens {
  const userToken = token(credentials, "userToken", "xoxp-");
  if (userToken === undefined) throw new AdapterError("auth", "the Slack userToken is missing");
  const appToken = token(credentials, "appToken", "xapp-");
  return appToken === undefined ? { userToken } : { userToken, appToken };
}
