import type { AdapterError } from "../../core/errors.ts";

export type Mailbox = "inbox" | "sent";

export interface RawMail {
  readonly mailbox: Mailbox;
  readonly uid: number;
  readonly seen: boolean;
  readonly receivedAt: Date;
  readonly source: Buffer;
}

export interface Envelope {
  readonly from: string;
  readonly to: string;
}

/** The IMAP side. Every method rejects with an `AdapterError`. */
export interface MailStore {
  /** The newest `limit` messages of the mailbox. */
  recent(mailbox: Mailbox, limit: number): Promise<RawMail[]>;
  search(query: string): Promise<RawMail[]>;
  /** True when the server files SMTP-sent mail into Sent by itself (Gmail). */
  savesSentCopies(): Promise<boolean>;
  appendSent(source: Buffer): Promise<void>;
  /** Calls `listener` for each message that arrives in INBOX; returns the stop function. */
  watchInbox(listener: (mail: RawMail) => void, onError: (error: AdapterError) => void): () => void;
  close(): Promise<void>;
}

/** The SMTP side. `send` rejects with an `AdapterError`. */
export interface MailSender {
  send(source: Buffer, envelope: Envelope): Promise<void>;
  close(): void;
}
