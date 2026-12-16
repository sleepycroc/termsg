import type { AdapterError } from "../../core/errors.ts";
import type { Envelope, MailSender, MailStore, Mailbox, RawMail } from "./transport.ts";

export const ME = "me@example.com";

export async function fixture(
  name: string,
  mailbox: Mailbox,
  uid: number,
  seen = true,
): Promise<RawMail> {
  const source = Buffer.from(
    await Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).bytes(),
  );
  return { mailbox, uid, seen, receivedAt: new Date(0), source };
}

/** INBOX: alice-1 (seen), alice-2 (unread), bob (unread HTML). Sent: alice reply, carol. */
export async function mailboxFixtures(): Promise<RawMail[]> {
  return Promise.all([
    fixture("inbox-alice-1.eml", "inbox", 1),
    fixture("inbox-bob-html.eml", "inbox", 2, false),
    fixture("inbox-alice-2.eml", "inbox", 3, false),
    fixture("sent-carol.eml", "sent", 1),
    fixture("sent-alice-1.eml", "sent", 2),
  ]);
}

export interface FakeStore {
  readonly store: MailStore;
  readonly appended: Buffer[];
  deliver(mail: RawMail): void;
  fail(error: AdapterError): void;
  watching(): boolean;
}

export function fakeStore(mails: readonly RawMail[], savesSentCopies: boolean): FakeStore {
  const stored = [...mails];
  const appended: Buffer[] = [];
  let watcher:
    | { listener: (mail: RawMail) => void; onError: (error: AdapterError) => void }
    | undefined;
  return {
    appended,
    store: {
      async recent(mailbox, limit) {
        return stored.filter((mail) => mail.mailbox === mailbox).slice(-limit);
      },
      async search(query) {
        return stored.filter((mail) => mail.source.toString("utf8").includes(query));
      },
      async savesSentCopies() {
        return savesSentCopies;
      },
      async appendSent(source) {
        appended.push(source);
      },
      watchInbox(listener, onError) {
        watcher = { listener, onError };
        return () => {
          watcher = undefined;
        };
      },
      async close() {
        watcher = undefined;
      },
    },
    deliver(mail) {
      stored.push(mail);
      watcher?.listener(mail);
    },
    fail(error) {
      watcher?.onError(error);
    },
    watching: () => watcher !== undefined,
  };
}

export interface SentMail {
  readonly source: Buffer;
  readonly envelope: Envelope;
}

export function fakeSender(): { readonly sender: MailSender; readonly sent: SentMail[] } {
  const sent: SentMail[] = [];
  return {
    sent,
    sender: {
      async send(source, envelope) {
        sent.push({ source, envelope });
      },
      close() {},
    },
  };
}
