import type { ServiceDefinition } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { createSlackAdapter } from "./adapter.ts";
import { slackApi } from "./api.ts";
import { DEFAULT_SLACK_OPTIONS, slackTokens, type SlackOptions } from "./config.ts";
import { slackLogin } from "./login.ts";
import { stringField } from "./wire.ts";

const SETUP_DOC = "docs/services/slack.md";

export function createSlackService(
  options: SlackOptions = DEFAULT_SLACK_OPTIONS,
): ServiceDefinition {
  return {
    id: "slack",
    credentials: [
      {
        key: "userToken",
        label: "User OAuth Token (xoxp-...)",
        secret: true,
        help: `OAuth & Permissions > User OAuth Token of your own Slack app; see ${SETUP_DOC}`,
      },
      {
        key: "appToken",
        label: "App-Level Token (xapp-...)",
        secret: true,
        optional: true,
        help: `Basic Information > App-Level Tokens (connections:write) for realtime; without it termsg polls every 5 s`,
      },
    ],
    logins: [{ id: "browser", label: "브라우저", ...slackLogin(options) }],
    create: (ctx) => createSlackAdapter(ctx, options),
    async verify(ctx) {
      const tokens = slackTokens(ctx.credentials);
      const identity = await slackApi(tokens.userToken, options)("auth.test");
      const user = stringField(identity, "user");
      if (user === undefined) throw new AdapterError("auth", "Slack auth.test returned no user");
      if (tokens.appToken !== undefined) {
        await slackApi(tokens.appToken, options)("apps.connections.open");
      }
      const team = stringField(identity, "team");
      return { account: team === undefined ? user : `${user} @ ${team}` };
    },
  };
}

export const slackService = createSlackService();
