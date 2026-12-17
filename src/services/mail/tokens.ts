import type { Credentials, OAuthClient } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { OAuthAuth } from "./presets.ts";

/** An access token is refreshed this long before it ends. */
export const REFRESH_EARLY_MS = 60_000;

export type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export interface TokenSourceOptions {
  readonly tokenUrl: string;
  /** The owner's app (`config.oauth.<provider>`). */
  readonly client: OAuthClient | undefined;
  /** Sent with each refresh when set (Microsoft asks for the scopes again). */
  readonly scope: string | undefined;
  readonly refreshToken: string;
  readonly fetch: Fetch;
  readonly now: () => number;
  /** Persists a rotated refresh token (`ctx.saveCredentials`). */
  readonly save: (update: Credentials) => Promise<void>;
}

const RECONNECT = "the mail login expired or was revoked; connect mail again with /연결 메일";
/** The token endpoint answers a refused grant or client with one of these (RFC 6749 §5.2). */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([400, 401]);
const MS_PER_SECOND = 1_000;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Access tokens from a refresh token (RFC 6749 §6), kept in memory until shortly before they end.
 * Concurrent callers share one refresh. Error messages never quote a token or a response body.
 */
export function oauthTokens(options: TokenSourceOptions): OAuthAuth {
  let refreshToken = options.refreshToken;
  let cached: { readonly token: string; readonly expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function post(body: URLSearchParams): Promise<Response> {
    try {
      return await options.fetch(options.tokenUrl, {
        method: "POST",
        headers: { accept: "application/json" },
        body,
      });
    } catch (error) {
      throw new AdapterError("network", "could not reach the mail login's token server", {
        cause: error,
      });
    }
  }

  async function refresh(): Promise<string> {
    const clientId = options.client?.clientId;
    if (clientId === undefined) {
      throw new AdapterError(
        "auth",
        `config.oauth has no Client ID for the mail login; ${RECONNECT}`,
      );
    }
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId,
    });
    if (options.client?.clientSecret !== undefined) {
      body.set("client_secret", options.client.clientSecret);
    }
    if (options.scope !== undefined) body.set("scope", options.scope);
    const response = await post(body);
    if (REFUSED_STATUSES.has(response.status)) {
      throw new AdapterError("auth", `${RECONNECT} (HTTP ${response.status})`);
    }
    if (!response.ok) {
      throw new AdapterError(
        "unavailable",
        `the mail login's token server failed (HTTP ${response.status})`,
      );
    }
    const parsed: unknown = await response.json().catch(() => undefined);
    const fields = isRecord(parsed) ? parsed : {};
    const token = fields["access_token"];
    if (typeof token !== "string" || token === "") {
      throw new AdapterError("auth", `${RECONNECT} (no access token in the answer)`);
    }
    const rotated = fields["refresh_token"];
    if (typeof rotated === "string" && rotated !== "" && rotated !== refreshToken) {
      refreshToken = rotated;
      await options.save({ oauthRefreshToken: rotated });
    }
    const seconds = Number(fields["expires_in"]);
    const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds * MS_PER_SECOND : 0;
    cached = { token, expiresAt: options.now() + lifetime };
    return token;
  }

  return {
    kind: "oauth",
    refreshAt: () => (cached?.expiresAt ?? 0) - REFRESH_EARLY_MS,
    token(renew = false) {
      const fresh = cached !== undefined && options.now() < cached.expiresAt - REFRESH_EARLY_MS;
      if (!renew && fresh && cached !== undefined) return Promise.resolve(cached.token);
      pending ??= refresh().finally(() => {
        pending = undefined;
      });
      return pending;
    },
  };
}
