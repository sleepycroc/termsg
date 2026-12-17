import { oauthLoopback } from "../../auth/oauth-loopback.ts";
import type { AdapterContext, BrowserLogin } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { providerOf, type MailProvider, type OAuthTokens } from "./presets.ts";
import { oauthTokens, type Fetch } from "./tokens.ts";

export interface ProviderEndpoints {
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
}

export type Endpoints = Readonly<Record<MailProvider, ProviderEndpoints>>;

const MICROSOFT_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0";

export const PROVIDER_ENDPOINTS: Endpoints = {
  google: {
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
  },
  microsoft: {
    authorizeUrl: `${MICROSOFT_BASE}/authorize`,
    tokenUrl: `${MICROSOFT_BASE}/token`,
  },
};

interface ProviderLogin {
  readonly scope: string;
  readonly params: Readonly<Record<string, string>>;
  /** Google registers loopback IPs for desktop apps; Entra registers `http://localhost`. */
  readonly redirectHost: "127.0.0.1" | "localhost";
  readonly refreshScope: string | undefined;
}

const MICROSOFT_SCOPE = [
  "offline_access",
  "https://outlook.office.com/IMAP.AccessAsUser.All",
  "https://outlook.office.com/SMTP.Send",
].join(" ");

const LOGINS: Readonly<Record<MailProvider, ProviderLogin>> = {
  google: {
    scope: "https://mail.google.com/",
    params: { access_type: "offline", prompt: "consent" },
    redirectHost: "127.0.0.1",
    refreshScope: undefined,
  },
  microsoft: {
    scope: MICROSOFT_SCOPE,
    params: {},
    redirectHost: "localhost",
    refreshScope: MICROSOFT_SCOPE,
  },
};

export interface OAuthDeps {
  readonly endpoints: Endpoints;
  readonly fetch: Fetch;
  readonly now: () => number;
}

/**
 * Gmail and Outlook addresses log in through the browser; the login fills the refresh token.
 * Their preset supplies the servers, so a browser login asks neither the password nor the hosts.
 */
export function mailLogin(deps: OAuthDeps): BrowserLogin {
  return {
    fills: ["authMethod", "oauthRefreshToken"],
    skips: ["password", "imapHost", "imapPort", "smtpHost", "smtpPort"],
    provider: (answers) => providerOf(answers["address"]),
    available: (answers) => providerOf(answers["address"]) !== undefined,
    async run(ctx) {
      const address = ctx.credentials["address"]?.trim().toLowerCase();
      const provider = providerOf(address);
      if (address === undefined || provider === undefined) {
        throw new AdapterError(
          "unsupported",
          "a browser login is only for Gmail and Outlook addresses",
        );
      }
      const client = ctx.oauth[provider];
      if (client?.clientId === undefined) {
        throw new AdapterError("auth", "the mail login needs the app's Client ID");
      }
      const login = LOGINS[provider];
      const json = await oauthLoopback({
        ...deps.endpoints[provider],
        clientId: client.clientId,
        ...(client.clientSecret === undefined ? {} : { clientSecret: client.clientSecret }),
        params: { ...login.params, scope: login.scope, login_hint: address },
        redirect: { host: login.redirectHost, port: 0, path: "/" },
        signal: ctx.signal,
        waiting: (url) => ctx.waiting(url),
        openUrl: (url) => ctx.openUrl(url),
        fetch: deps.fetch,
      });
      const refreshToken = json["refresh_token"];
      if (typeof refreshToken !== "string" || refreshToken === "") {
        throw new AdapterError(
          "auth",
          "the login gave no refresh token; allow offline access and try again",
        );
      }
      return { authMethod: provider, oauthRefreshToken: refreshToken };
    },
  };
}

/** The access-token sources of `ctx`'s account; a rotated refresh token is saved through `ctx`. */
export function tokensFor(deps: OAuthDeps, ctx: AdapterContext): OAuthTokens {
  return (provider, refreshToken) =>
    oauthTokens({
      tokenUrl: deps.endpoints[provider].tokenUrl,
      client: ctx.oauth[provider],
      scope: LOGINS[provider].refreshScope,
      refreshToken,
      fetch: deps.fetch,
      now: deps.now,
      save: (update) => ctx.saveCredentials(update),
    });
}
