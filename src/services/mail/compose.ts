import MailComposer from "nodemailer/lib/mail-composer";
import type { MailEntry } from "./parse.ts";

export interface Outgoing {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly inReplyTo?: string;
  readonly references?: readonly string[];
}

const SUBJECT_LIMIT = 78;
const REPLY_PREFIX = /^(?:re\s*:\s*)+/i;

function firstLineSubject(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  return line.trim().slice(0, SUBJECT_LIMIT);
}

export function outgoingMail(
  from: string,
  to: string,
  text: string,
  previous?: MailEntry,
): Outgoing {
  if (previous === undefined) return { from, to, subject: firstLineSubject(text), text };
  const subject = `Re: ${previous.subject.replace(REPLY_PREFIX, "")}`;
  const parent = previous.messageId;
  if (parent === undefined) return { from, to, subject, text };
  return {
    from,
    to,
    subject,
    text,
    inReplyTo: parent,
    references: [...previous.references, parent],
  };
}

export async function composeMail(mail: Outgoing): Promise<Buffer> {
  return new MailComposer({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    ...(mail.inReplyTo === undefined ? {} : { inReplyTo: mail.inReplyTo }),
    ...(mail.references === undefined ? {} : { references: [...mail.references] }),
  })
    .compile()
    .build();
}
