import { simpleParser, type AddressObject, type EmailAddress } from "mailparser";
import { trimQuotedReply } from "./quote.ts";
import type { Mailbox, RawMail } from "./transport.ts";

export interface Correspondent {
  readonly address: string;
  readonly name: string;
}

export interface MailEntry {
  readonly mailbox: Mailbox;
  /** Stable identity across INBOX and Sent: the Message-ID, else mailbox and UID. */
  readonly key: string;
  readonly messageId?: string;
  readonly references: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly sentAt: Date;
  readonly seen: boolean;
  readonly fromMe: boolean;
  readonly sender: string;
  readonly counterpart: Correspondent;
}

function flatten(list: readonly EmailAddress[]): EmailAddress[] {
  return list.flatMap((entry) => (entry.group === undefined ? [entry] : flatten(entry.group)));
}

function people(field: AddressObject | AddressObject[] | undefined): Correspondent[] {
  if (field === undefined) return [];
  const objects = Array.isArray(field) ? field : [field];
  return flatten(objects.flatMap((object) => object.value)).flatMap((entry) =>
    entry.address === undefined
      ? []
      : [{ address: entry.address.toLowerCase(), name: entry.name.trim() }],
  );
}

function referenceList(references: string | string[] | undefined): string[] {
  if (references === undefined) return [];
  return Array.isArray(references) ? references : references.split(/\s+/).filter(Boolean);
}

/** `me` is the account address in lowercase. Mail in Sent is mine, so it always has a chat. */
export function parseMail(
  raw: RawMail & { readonly mailbox: "sent" },
  me: string,
): Promise<MailEntry>;
/** Undefined for received mail without a From address: it belongs to no chat. */
export function parseMail(raw: RawMail, me: string): Promise<MailEntry | undefined>;
export async function parseMail(raw: RawMail, me: string): Promise<MailEntry | undefined> {
  const parsed = await simpleParser(raw.source);
  const [from] = people(parsed.from);
  const fromMe = raw.mailbox === "sent" || from?.address === me;
  const recipients = [...people(parsed.to), ...people(parsed.cc)];
  const counterpart = fromMe
    ? (recipients.find((person) => person.address !== me) ?? { address: me, name: "" })
    : from;
  if (counterpart === undefined) return undefined;
  const subject = parsed.subject?.trim() ?? "";
  const body = trimQuotedReply(parsed.text ?? "");
  const messageId = parsed.messageId;
  return {
    mailbox: raw.mailbox,
    key: messageId ?? `${raw.mailbox}:${raw.uid}`,
    ...(messageId === undefined ? {} : { messageId }),
    references: referenceList(parsed.references),
    subject,
    text: [subject, body].filter((part) => part !== "").join("\n"),
    sentAt: parsed.date ?? raw.receivedAt,
    seen: raw.seen,
    fromMe,
    sender: from === undefined ? "" : from.name || from.address,
    counterpart,
  };
}
