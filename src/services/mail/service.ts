import type { AdapterContext, CredentialField, ServiceDefinition } from "../../core/adapter.ts";
import { createMailAdapter } from "./adapter.ts";
import {
  connectImap,
  imapFlowClient,
  logoutImap,
  sentMailboxPath,
  type ClientFactory,
} from "./imap-client.ts";
import { timerDelay } from "./imap-watch.ts";
import { createImapStore } from "./imap.ts";
import { mailLogin, PROVIDER_ENDPOINTS, tokensFor, type OAuthDeps } from "./login.ts";
import { resolveAccount } from "./presets.ts";
import { createSmtpSender, nodemailerTransport, type TransportFactory } from "./smtp.ts";

const CREDENTIALS: readonly CredentialField[] = [
  { key: "address", label: "Email address", secret: false, help: "e.g. me@gmail.com" },
  {
    key: "authMethod",
    label: "Login method",
    secret: false,
    optional: true,
    hidden: true,
    help: "password, google or microsoft; set by the browser login",
  },
  {
    key: "oauthRefreshToken",
    label: "OAuth refresh token",
    secret: true,
    optional: true,
    hidden: true,
    help: "Set by the browser login",
  },
  {
    key: "password",
    label: "App password",
    secret: true,
    optional: true,
    help: "An app password from your mail provider, not your login password (see docs/services/mail.md)",
  },
  {
    key: "imapHost",
    label: "IMAP host",
    secret: false,
    optional: true,
    help: "Leave empty for Gmail, Naver, Daum, Kakao, Outlook and iCloud",
  },
  { key: "imapPort", label: "IMAP port", secret: false, optional: true, help: "Default 993" },
  {
    key: "smtpHost",
    label: "SMTP host",
    secret: false,
    optional: true,
    help: "Leave empty for a known provider",
  },
  {
    key: "smtpPort",
    label: "SMTP port",
    secret: false,
    optional: true,
    help: "Default 465, or the provider's port",
  },
];

export interface MailDeps extends OAuthDeps {
  readonly createClient: ClientFactory;
  readonly createTransport: TransportFactory;
}

const DEFAULT_DEPS: MailDeps = {
  createClient: imapFlowClient,
  createTransport: nodemailerTransport,
  endpoints: PROVIDER_ENDPOINTS,
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
};

export function createMailService(overrides: Partial<MailDeps> = {}): ServiceDefinition {
  const deps: MailDeps = { ...DEFAULT_DEPS, ...overrides };
  const { createClient, createTransport } = deps;
  const accountOf = (ctx: AdapterContext) => resolveAccount(ctx.credentials, tokensFor(deps, ctx));
  return {
    id: "mail",
    credentials: CREDENTIALS,
    logins: [{ id: "browser", label: "브라우저", ...mailLogin(deps) }],
    create(ctx) {
      const account = accountOf(ctx);
      return createMailAdapter({
        address: account.address,
        store: createImapStore(account, {
          createClient,
          log: (message) => ctx.log(message),
          delay: timerDelay,
        }),
        sender: createSmtpSender(account, createTransport),
      });
    },
    async verify(ctx) {
      const account = accountOf(ctx);
      const imap = await connectImap(account, createClient, (error) =>
        ctx.log(`mail: IMAP connection error: ${error.message}`),
      );
      try {
        await sentMailboxPath(imap);
      } finally {
        await logoutImap(imap);
      }
      ctx.signal?.throwIfAborted();
      const smtp = createSmtpSender(account, createTransport);
      try {
        await smtp.verify();
      } finally {
        smtp.close();
      }
      return { account: account.address };
    },
  };
}

export const mailService = createMailService();
