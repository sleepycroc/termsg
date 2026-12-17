import {
  OAUTH_PROVIDERS,
  type OAuthClient,
  type OAuthConfig,
  type OAuthProvider,
} from "../core/adapter.ts";

export interface ProviderInfo {
  readonly name: string;
  /** Whether the login also asks for the app's client secret (optional to answer). */
  readonly needsSecret: boolean;
  /** Where the owner learns how to register the app. */
  readonly doc: string;
}

const DOCS = "https://github.com/sleepycroc/termsg/blob/main/docs/services";

export const PROVIDERS: Readonly<Record<OAuthProvider, ProviderInfo>> = {
  slack: { name: "Slack", needsSecret: false, doc: `${DOCS}/slack.md` },
  google: { name: "Google", needsSecret: true, doc: `${DOCS}/mail.md` },
  microsoft: { name: "Microsoft", needsSecret: false, doc: `${DOCS}/mail.md` },
};

/** Client IDs termsg ships with; empty until termsg registers its own apps. */
const BUILT_IN_CLIENT_IDS: Readonly<Partial<Record<OAuthProvider, string>>> = {};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseClient(raw: unknown, builtIn: string | undefined): OAuthClient | undefined {
  const fields = isRecord(raw) ? raw : {};
  const clientId = typeof fields["clientId"] === "string" ? fields["clientId"] : builtIn;
  const clientSecret = fields["clientSecret"];
  const client = {
    ...(clientId === undefined || clientId === "" ? {} : { clientId }),
    ...(typeof clientSecret === "string" && clientSecret !== "" ? { clientSecret } : {}),
  };
  return Object.keys(client).length === 0 ? undefined : client;
}

/** The usable part of `config.oauth`; anything malformed is left out, never an error. */
export function parseOAuth(raw: unknown): OAuthConfig {
  const providers = isRecord(raw) ? raw : {};
  return Object.fromEntries(
    OAUTH_PROVIDERS.flatMap((provider) => {
      const client = parseClient(providers[provider], BUILT_IN_CLIENT_IDS[provider]);
      return client === undefined ? [] : [[provider, client]];
    }),
  );
}

/** `raw` (`config.oauth` as written) with `client` merged into `provider`, other keys kept. */
export function withClient(raw: unknown, provider: OAuthProvider, client: OAuthClient): unknown {
  const providers = isRecord(raw) ? raw : {};
  const current = isRecord(providers[provider]) ? providers[provider] : {};
  return { ...providers, [provider]: { ...current, ...client } };
}
