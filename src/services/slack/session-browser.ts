import { join } from "node:path";
import type { CdpSession } from "../../auth/cdp.ts";
import { findBrowser } from "../../auth/cookie-login-browser.ts";
import { cookieLogin, cookiesNamed } from "../../auth/cookie-login.ts";
import type { Credentials, LoginContext } from "../../core/adapter.ts";
import type { SlackOptions } from "./config.ts";
import { isRecord } from "./wire.ts";

const TOKEN_PATTERN = /xoxc-[A-Za-z0-9-]+/;

/** Reads `localStorage.localConfig_v2` without failing on a page that has no storage yet. */
const READ_LOCAL_CONFIG =
  "(() => { try { return localStorage.getItem('localConfig_v2'); } catch { return null; } })()";

export const SESSION_FIELDS = ["sessionToken", "sessionCookie", "userAgent", "teamDomain"];

export interface BrowserTarget {
  readonly url: string;
  readonly teamId?: string;
}

interface Captured {
  readonly token: string;
  readonly teamDomain?: string;
}

export function tokenInText(text: unknown): string | undefined {
  return typeof text === "string" ? TOKEN_PATTERN.exec(text)?.[0] : undefined;
}

function domainOf(team: Readonly<Record<string, unknown>>): string | undefined {
  if (typeof team["domain"] === "string" && team["domain"] !== "") return team["domain"];
  const url = typeof team["url"] === "string" ? URL.parse(team["url"]) : null;
  return url?.hostname.replace(/\.slack\.com$/, "");
}

/**
 * The session token in a `localConfig_v2` value: `teams[teamId].token`, else the last active
 * team's, else the first team holding an `xoxc-` token.
 */
export function localConfigToken(raw: string, teamId?: string): Captured | undefined {
  let config: unknown;
  try {
    config = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  if (!isRecord(config) || !isRecord(config["teams"])) return undefined;
  const teams = config["teams"];
  const active = config["lastActiveTeamId"];
  const wanted = [teamId, typeof active === "string" ? active : undefined, ...Object.keys(teams)];
  for (const id of wanted) {
    const team = id === undefined ? undefined : teams[id];
    if (!isRecord(team)) continue;
    const token = tokenInText(team["token"]);
    if (token === undefined) continue;
    const teamDomain = domainOf(team);
    return teamDomain === undefined ? { token } : { token, teamDomain };
  }
  return undefined;
}

async function storedToken(session: CdpSession, teamId?: string): Promise<Captured | undefined> {
  const answer = await session.call("Runtime.evaluate", {
    expression: READ_LOCAL_CONFIG,
    returnByValue: true,
  });
  const result = isRecord(answer) && isRecord(answer["result"]) ? answer["result"] : {};
  const value = result["value"];
  return typeof value === "string" ? localConfigToken(value, teamId) : undefined;
}

/**
 * Logs in through a Chromium window on a fresh temporary profile (visible in production; `options
 * .browser` makes it headless or fake in QA and tests). The token comes from `localConfig_v2` or
 * from `token=xoxc-…` in a request the page sends; it ends once the token and the `d` cookie of the
 * sign-in page's domain both exist. The UA saved is the browser's own.
 */
export function sessionBrowser(options: SlackOptions) {
  const domain = new URL(options.signinUrl).hostname.replace(/^www\./, "");
  return async (ctx: LoginContext, target?: BrowserTarget): Promise<Credentials> => {
    let fromRequests: string | undefined;
    const { value, userAgent } = await cookieLogin({
      ...options.browser,
      url: target?.url ?? options.signinUrl,
      browser: findBrowser(ctx.browserPath),
      profiles: join(ctx.stateDir, "login-profiles"),
      signal: ctx.signal,
      waiting: () => ctx.waiting(),
      async onPage(session) {
        session.on("Network.requestWillBeSent", (params) => {
          const request = isRecord(params["request"]) ? params["request"] : {};
          fromRequests ??= tokenInText(request["postData"]) ?? tokenInText(request["url"]);
        });
        await session.call("Network.enable");
      },
      async done({ cookies }, session) {
        const captured =
          (await storedToken(session, target?.teamId)) ??
          (fromRequests === undefined ? undefined : { token: fromRequests });
        const d = cookiesNamed(cookies, domain, ["d"])?.["d"];
        return captured === undefined || d === undefined ? undefined : { ...captured, d };
      },
    });
    return {
      sessionToken: value.token,
      sessionCookie: value.d,
      userAgent,
      ...(value.teamDomain === undefined ? {} : { teamDomain: value.teamDomain }),
    };
  };
}

export type SessionBrowser = ReturnType<typeof sessionBrowser>;
