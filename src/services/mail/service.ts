import type { CredentialField, ServiceDefinition } from "../../core/adapter.ts";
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
import { resolveAccount } from "./presets.ts";
import { createSmtpSender } from "./smtp.ts";

const CREDENTIALS: readonly CredentialField[] = [
  { key: "address", label: "Email address", secret: false, help: "e.g. me@gmail.com" },
  {
    key: "password",
    label: "App password",
    secret: true,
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

export function createMailService(createClient: ClientFactory): ServiceDefinition {
  return {
    id: "mail",
    credentials: CREDENTIALS,
    create(ctx) {
      const account = resolveAccount(ctx.credentials);
      return createMailAdapter({
        address: account.address,
        store: createImapStore(account, {
          createClient,
          log: (message) => ctx.log(message),
          delay: timerDelay,
        }),
        sender: createSmtpSender(account),
      });
    },
    async verify(ctx) {
      const account = resolveAccount(ctx.credentials);
      const imap = await connectImap(account, createClient, (error) =>
        ctx.log(`mail: IMAP connection error: ${error.message}`),
      );
      try {
        await sentMailboxPath(imap);
      } finally {
        await logoutImap(imap);
      }
      ctx.signal?.throwIfAborted();
      const smtp = createSmtpSender(account);
      try {
        await smtp.verify();
      } finally {
        smtp.close();
      }
      return { account: account.address };
    },
  };
}

export const mailService = createMailService(imapFlowClient);
