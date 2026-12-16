import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { SLACK_API_BASE_URL, type SlackApiOptions } from "./api.ts";

export interface SlackOptions extends SlackApiOptions {
  /** How often the open chat is polled when no app token enables Socket Mode. */
  readonly pollIntervalMs: number;
}

export const DEFAULT_SLACK_OPTIONS: SlackOptions = {
  baseUrl: SLACK_API_BASE_URL,
  sleep: (ms) => Bun.sleep(ms),
  pollIntervalMs: 5000,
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
