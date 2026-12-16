import { createTransport, type SMTPTransportOptions } from "nodemailer";
import { assertNever } from "../../core/types.ts";
import { connectionFailure, sendFailure } from "./failure.ts";
import type { MailAccount } from "./presets.ts";
import type { MailSender } from "./transport.ts";

export interface SmtpSender extends MailSender {
  verify(): Promise<void>;
}

function transportOptions({ smtp, address, password }: MailAccount): SMTPTransportOptions {
  const base: SMTPTransportOptions = {
    host: smtp.host,
    port: smtp.port,
    auth: { user: address, pass: password },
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

export function createSmtpSender(account: MailAccount): SmtpSender {
  const transporter = createTransport(transportOptions(account));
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
