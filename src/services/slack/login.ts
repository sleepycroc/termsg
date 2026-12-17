import { oauthLoopback } from "../../auth/oauth-loopback.ts";
import type { BrowserLogin } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { SlackOptions } from "./config.ts";
import { isRecord, stringField } from "./wire.ts";

/**
 * The user scopes of `docs/services/slack-app-manifest.yml`. A desktop (localhost + PKCE) redirect
 * cannot request bot scopes, so the authorize URL carries these as `user_scope` and no `scope`.
 */
export const SLACK_USER_SCOPES = [
  "channels:read",
  "channels:history",
  "groups:read",
  "groups:history",
  "im:read",
  "im:history",
  "mpim:read",
  "mpim:history",
  "chat:write",
  "search:read",
  "users:read",
] as const;

/** The path of the manifest's redirect URL `http://localhost:47615/slack/callback`. */
export const SLACK_CALLBACK_PATH = "/slack/callback";

/** The authorize page and `oauth.v2.access` sit next to the Web API root `baseUrl`. */
export function slackEndpoints(baseUrl: string): { authorize: string; token: string } {
  return {
    authorize: new URL("../oauth/v2/authorize", baseUrl).href,
    token: new URL("oauth.v2.access", baseUrl).href,
  };
}

export function userTokenOf(answer: Readonly<Record<string, unknown>>): string {
  if (answer["ok"] !== true) {
    const code = typeof answer["error"] === "string" ? answer["error"] : "unknown_error";
    throw new AdapterError("auth", `Slack oauth.v2.access failed: ${code}`);
  }
  const user = answer["authed_user"];
  const token = isRecord(user) ? stringField(user, "access_token") : undefined;
  if (token === undefined || token === "") {
    throw new AdapterError("auth", "Slack oauth.v2.access returned no user token");
  }
  return token;
}

/**
 * Logs in through the owner's own Slack app with OAuth v2 and PKCE
 * (https://docs.slack.dev/authentication/using-pkce). No client secret is sent, as a PKCE app is
 * a public client.
 */
export function slackLogin(options: SlackOptions): BrowserLogin {
  return {
    fills: ["userToken"],
    skips: ["sessionToken", "sessionCookie"],
    provider: () => "slack",
    available: () => true,
    async run(ctx) {
      const clientId = ctx.oauth.slack?.clientId;
      if (clientId === undefined) throw new AdapterError("auth", "the Slack Client ID is missing");
      const endpoints = slackEndpoints(options.baseUrl);
      const answer = await oauthLoopback({
        authorizeUrl: endpoints.authorize,
        tokenUrl: endpoints.token,
        clientId,
        params: { user_scope: SLACK_USER_SCOPES.join(",") },
        redirect: { host: "localhost", port: options.loginPort, path: SLACK_CALLBACK_PATH },
        signal: ctx.signal,
        waiting: (url) => ctx.waiting(url),
        openUrl: (url) => ctx.openUrl(url),
        fetch: (input, init) => fetch(input, init),
      });
      return { userToken: userTokenOf(answer) };
    },
  };
}
