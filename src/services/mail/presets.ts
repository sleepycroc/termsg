import type { Credentials, OAuthProvider } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";

/**
 * - `tls`: TLS from the first byte (ports 993 and 465)
 * - `starttls`: plain connect, then STARTTLS is required before login
 * - `loopback`: a server on this machine (a local bridge); TLS is used when offered, its
 *   certificate is not checked
 */
export type Security = "tls" | "starttls" | "loopback";

export interface Endpoint {
  readonly host: string;
  readonly port: number;
  readonly security: Security;
}

/** The OAuth providers whose mail a browser login reaches. */
export type MailProvider = Extract<OAuthProvider, "google" | "microsoft">;

export interface OAuthAuth {
  readonly kind: "oauth";
  /**
   * A current access token. `renew` asks for a new one even when the cached one has not expired,
   * after the server refused it. Rejects with an `AdapterError`.
   */
  token(renew?: boolean): Promise<string>;
  /** When (ms since the epoch) the token `token` last returned is due for a refresh. */
  refreshAt(): number;
}

export type MailAuth = { readonly kind: "password"; readonly password: string } | OAuthAuth;

/** Makes the access-token source of a browser-login account from its stored refresh token. */
export type OAuthTokens = (provider: MailProvider, refreshToken: string) => OAuthAuth;

export interface MailAccount {
  readonly address: string;
  readonly auth: MailAuth;
  readonly imap: Endpoint;
  readonly smtp: Endpoint;
}

interface Preset {
  readonly imapHost: string;
  readonly smtpHost: string;
  readonly smtpPort: number;
}

const IMAPS_PORT = 993;
const SMTPS_PORT = 465;
const SUBMISSION_PORT = 587;

const GMAIL: Preset = {
  imapHost: "imap.gmail.com",
  smtpHost: "smtp.gmail.com",
  smtpPort: SMTPS_PORT,
};
const NAVER: Preset = {
  imapHost: "imap.naver.com",
  smtpHost: "smtp.naver.com",
  smtpPort: SMTPS_PORT,
};
const DAUM: Preset = { imapHost: "imap.daum.net", smtpHost: "smtp.daum.net", smtpPort: SMTPS_PORT };
const KAKAO: Preset = {
  imapHost: "imap.kakao.com",
  smtpHost: "smtp.kakao.com",
  smtpPort: SMTPS_PORT,
};
const OUTLOOK: Preset = {
  imapHost: "outlook.office365.com",
  smtpHost: "smtp-mail.outlook.com",
  smtpPort: SUBMISSION_PORT,
};
const ICLOUD: Preset = {
  imapHost: "imap.mail.me.com",
  smtpHost: "smtp.mail.me.com",
  smtpPort: SUBMISSION_PORT,
};

const PRESETS: ReadonlyMap<string, Preset> = new Map([
  ["gmail.com", GMAIL],
  ["googlemail.com", GMAIL],
  ["naver.com", NAVER],
  ["daum.net", DAUM],
  ["hanmail.net", DAUM],
  ["kakao.com", KAKAO],
  ["outlook.com", OUTLOOK],
  ["hotmail.com", OUTLOOK],
  ["live.com", OUTLOOK],
  ["msn.com", OUTLOOK],
  ["icloud.com", ICLOUD],
  ["me.com", ICLOUD],
  ["mac.com", ICLOUD],
]);

/** Only these consumer domains log in through the browser; custom domains keep the app password. */
const OAUTH_DOMAINS: ReadonlyMap<string, MailProvider> = new Map([
  ["gmail.com", "google"],
  ["googlemail.com", "google"],
  ["outlook.com", "microsoft"],
  ["hotmail.com", "microsoft"],
  ["live.com", "microsoft"],
  ["msn.com", "microsoft"],
]);

/** The provider a browser login for `address` uses, or `undefined` when it has none. */
export function providerOf(address: string | undefined): MailProvider | undefined {
  const domain = address?.trim().toLowerCase().split("@")[1];
  return domain === undefined ? undefined : OAUTH_DOMAINS.get(domain);
}

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);

function securityFor(host: string, port: number): Security {
  if (LOOPBACK_HOSTS.has(host)) return "loopback";
  return port === IMAPS_PORT || port === SMTPS_PORT ? "tls" : "starttls";
}

function field(credentials: Credentials, key: string): string | undefined {
  const value = credentials[key]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function portField(credentials: Credentials, key: string): number | undefined {
  const raw = field(credentials, key);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new AdapterError("auth", `${key} must be a port number, got "${raw}"`);
  }
  return parsed;
}

function endpoint(host: string, portNumber: number): Endpoint {
  return { host, port: portNumber, security: securityFor(host, portNumber) };
}

/** A config without `authMethod` predates browser logins and uses its password. */
function authOf(credentials: Credentials, tokens: OAuthTokens | undefined): MailAuth {
  const method = field(credentials, "authMethod") ?? "password";
  if (method === "password") {
    const password = field(credentials, "password");
    if (password === undefined) throw new AdapterError("auth", "password is required");
    return { kind: "password", password };
  }
  if (method !== "google" && method !== "microsoft") {
    throw new AdapterError(
      "auth",
      `authMethod must be password, google or microsoft, got "${method}"`,
    );
  }
  const refreshToken = field(credentials, "oauthRefreshToken");
  if (refreshToken === undefined || tokens === undefined) {
    throw new AdapterError(
      "auth",
      "the browser login is missing; connect mail again with /연결 메일",
    );
  }
  return tokens(method, refreshToken);
}

/**
 * Reads the connect-form credentials; explicit hosts and ports win over the domain preset.
 * `tokens` serves the access tokens of a browser-login account.
 */
export function resolveAccount(credentials: Credentials, tokens?: OAuthTokens): MailAccount {
  const address = field(credentials, "address")?.toLowerCase();
  const domain = address?.split("@")[1];
  if (address === undefined || domain === undefined || domain === "") {
    throw new AdapterError("auth", "address must be a full email address");
  }
  const auth = authOf(credentials, tokens);

  const preset = PRESETS.get(domain);
  const imapHost = field(credentials, "imapHost") ?? preset?.imapHost;
  const smtpHost = field(credentials, "smtpHost") ?? preset?.smtpHost;
  if (imapHost === undefined || smtpHost === undefined) {
    throw new AdapterError(
      "unsupported",
      `no server preset for ${domain}; set imapHost and smtpHost`,
    );
  }
  const smtpPort =
    portField(credentials, "smtpPort") ??
    (preset?.smtpHost === smtpHost ? preset.smtpPort : SMTPS_PORT);
  return {
    address,
    auth,
    imap: endpoint(imapHost, portField(credentials, "imapPort") ?? IMAPS_PORT),
    smtp: endpoint(smtpHost, smtpPort),
  };
}
