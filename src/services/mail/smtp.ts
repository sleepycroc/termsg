import { createTransport, type SMTPTransportOptions } from "nodemailer";
import { assertNever } from "../../core/types.ts";
import { connectionFailure, sendFailure } from "./failure.ts";
import type { MailAccount } from "./presets.ts";
import type { MailSender } from "./transport.ts";

export interface SmtpSender extends MailSender {
  verify(): Promise<void>;
}

/** The part of a nodemailer transporter the sender uses, so tests can check the options. */
export interface SmtpTransport {
  sendMail(mail: {
    readonly envelope: { readonly from: string; readonly to: string[] };
    readonly raw: Buffer;
  }): Promise<unknown>;
  verify(): Promise<unknown>;
  close(): void;
}

export type TransportFactory = (options: SMTPTransportOptions) => SmtpTransport;

export const nodemailerTransport: TransportFactory = (options) => createTransport(options);

const asError = (thrown: unknown): Error =>
  thrown instanceof Error ? thrown : new Error(String(thrown));

/**
 * A browser-login account authenticates with XOAUTH2 through nodemailer's provisioning callback.
 * nodemailer reuses a provisioned token until the expiry handed back (absolute ms; none means
 * forever), so it gets the moment the token source would refresh; after the server refuses a
 * token it asks once more with `renew` set and retries.
 */
function authOptions({ address, auth }: MailAccount): SMTPTransportOptions["auth"] {
  switch (auth.kind) {
    case "password":
      return { user: address, pass: auth.password };
    case "oauth":
      return {
        type: "OAuth2",
        user: address,
        provisionCallback(_user, renew, callback) {
          auth.token(renew).then(
            (token) => callback(null, token, auth.refreshAt()),
            (error: unknown) => callback(asError(error)),
          );
        },
      };
    default:
      return assertNever(auth);
  }
}

function transportOptions(account: MailAccount): SMTPTransportOptions {
  const { smtp } = account;
  const base: SMTPTransportOptions = {
    host: smtp.host,
    port: smtp.port,
    auth: authOptions(account),
  };
  switch (smtp.security) {
    case "tls":
      return { ...base, secure: true };
    case "starttls":
      return { ...base, secure: false, requireTLS: true };
    case "loopback":
      return { ...base, secure: false, tls: { rejectUnauthorized: false } };
    default:
      return assertNever(smtp.security);
  }
}

export function createSmtpSender(
  account: MailAccount,
  openTransport: TransportFactory = nodemailerTransport,
): SmtpSender {
  const transporter = openTransport(transportOptions(account));
  return {
    async send(source, envelope) {
      try {
        await transporter.sendMail({
          envelope: { from: envelope.from, to: [envelope.to] },
          raw: source,
        });
      } catch (error) {
        throw sendFailure(error);
      }
    },
    async verify() {
      try {
        await transporter.verify();
      } catch (error) {
        throw connectionFailure(error);
      }
    },
    close() {
      transporter.close();
    },
  };
}
