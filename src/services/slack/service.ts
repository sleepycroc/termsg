import type { LoginMethod, ServiceDefinition } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { createSlackAdapter } from "./adapter.ts";
import { slackApi } from "./api.ts";
import { authOf, DEFAULT_SLACK_OPTIONS, slackTokens, type SlackOptions } from "./config.ts";
import { slackLogin } from "./login.ts";
import { SESSION_FIELDS, sessionBrowser } from "./session-browser.ts";
import { emailLogin } from "./session-email.ts";
import { KEYCHAIN_EXPLAIN, slackSessionImport } from "./session-import.ts";
import { systemImport } from "../../auth/app-import/system.ts";
import { stringField } from "./wire.ts";

const SETUP_DOC = "docs/services/slack.md";

export const SESSION_NOTICE =
  "비공식 방식이에요. 회사(Enterprise) 워크스페이스에서는 관리자에게 알림이 가거나 로그아웃될 수 있어요. 걱정되면 공식 앱(OAuth)을 고르세요";

function slackLogins(options: SlackOptions): readonly LoginMethod[] {
  const browser = sessionBrowser(options);
  const session = {
    fills: SESSION_FIELDS,
    skips: ["userToken", "appToken"],
    provider: () => undefined,
    available: () => true,
    notice: () => SESSION_NOTICE,
  };
  const platform = (options.importSystem ?? systemImport()).platform;
  const importMethod: LoginMethod = {
    id: "import",
    label: "맥에 로그인된 앱에서 가져오기",
    ...session,
    notice: () => `${SESSION_NOTICE}\n\n${KEYCHAIN_EXPLAIN}`,
    available: () => platform === "darwin",
    run: slackSessionImport(options),
  };
  return [
    { id: "email", label: "이메일 코드", ...session, run: emailLogin(options, browser) },
    { id: "browser", label: "브라우저", ...session, run: (ctx) => browser(ctx) },
    importMethod,
    { id: "oauth", label: "공식 앱(OAuth)", ...slackLogin(options) },
  ];
}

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
        optional: true,
        help: `OAuth & Permissions > User OAuth Token of your own Slack app (required here); see ${SETUP_DOC}`,
      },
      {
        key: "appToken",
        label: "App-Level Token (xapp-...)",
        secret: true,
        optional: true,
        help: `Basic Information > App-Level Tokens (connections:write) for realtime; without it termsg polls every 5 s`,
      },
      {
        key: "sessionToken",
        label: "Session token (xoxc-...)",
        secret: true,
        hidden: true,
        help: "",
      },
      { key: "sessionCookie", label: "Session cookie (d)", secret: true, hidden: true, help: "" },
      { key: "userAgent", label: "Login User-Agent", secret: false, hidden: true, help: "" },
      { key: "teamDomain", label: "Workspace domain", secret: false, hidden: true, help: "" },
    ],
    logins: slackLogins(options),
    create: (ctx) => createSlackAdapter(ctx, options),
    async verify(ctx) {
      const tokens = slackTokens(ctx.credentials);
      const identity = await slackApi(authOf(tokens), options)("auth.test");
      const user = stringField(identity, "user");
      if (user === undefined) throw new AdapterError("auth", "Slack auth.test returned no user");
      if (tokens.kind === "user" && tokens.appToken !== undefined) {
        await slackApi({ token: tokens.appToken }, options)("apps.connections.open");
      }
      const team = stringField(identity, "team");
      return { account: team === undefined ? user : `${user} @ ${team}` };
    },
  };
}

export const slackService = createSlackService();
