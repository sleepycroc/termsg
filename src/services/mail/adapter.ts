import type { Adapter } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { AdapterEvent, ChatId, Message } from "../../core/types.ts";
import { composeMail, outgoingMail } from "./compose.ts";
import { parseMail, type MailEntry } from "./parse.ts";
import { groupChats, mergeEntries, pageOf, threadOf, toMessage } from "./threads.ts";
import type { MailSender, MailStore, RawMail } from "./transport.ts";

export interface MailConnection {
  /** The account address in lowercase. */
  readonly address: string;
  readonly store: MailStore;
  readonly sender: MailSender;
}

const SCAN_LIMIT = 200;

function asError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new AdapterError("unavailable", String(thrown));
}

export function createMailAdapter({ address, store, sender }: MailConnection): Adapter {
  let entries: MailEntry[] = [];
  let scanned = false;
  let stopWatching: (() => void) | undefined;
  const listeners = new Set<(event: AdapterEvent) => void>();

  const emit = (event: AdapterEvent) => {
    for (const listener of listeners) listener(event);
  };
  const parseAll = async (mails: readonly RawMail[]) =>
    (await Promise.all(mails.map((mail) => parseMail(mail, address)))).filter(
      (entry) => entry !== undefined,
    );

  async function scan(): Promise<void> {
    const [inbox, sent] = await Promise.all([
      store.recent("inbox", SCAN_LIMIT),
      store.recent("sent", SCAN_LIMIT),
    ]);
    entries = mergeEntries(entries, await parseAll([...inbox, ...sent]));
    scanned = true;
  }

  async function deliver(mail: RawMail): Promise<void> {
    const entry = await parseMail(mail, address);
    if (entry === undefined || entries.some((known) => known.key === entry.key)) return;
    entries = mergeEntries(entries, [entry]);
    emit({ type: "message", message: toMessage(entry) });
  }

  async function fileSentCopy(source: Buffer): Promise<void> {
    try {
      if (!(await store.savesSentCopies())) await store.appendSent(source);
    } catch (error) {
      if (!(error instanceof AdapterError)) throw error;
      emit({ type: "error", error });
    }
  }

  async function compose(to: ChatId, text: string): Promise<Buffer> {
    try {
      return await composeMail(outgoingMail(address, to, text, threadOf(entries, to).at(-1)));
    } catch (error) {
      throw new AdapterError("not_sent", "could not build the mail", { cause: error });
    }
  }

  return {
    async listChats() {
      await scan();
      return groupChats(entries);
    },
    async fetchMessages(id, page) {
      if (!scanned) await scan();
      const thread = threadOf(entries, id);
      if (thread.length === 0) throw new AdapterError("unavailable", `no mail with ${id}`);
      return pageOf(thread.map(toMessage), page);
    },
    async send(id, text) {
      if (!scanned) await scan();
      const source = await compose(id, text);
      await sender.send(source, { from: address, to: id });
      await fileSentCopy(source);
      const sent = { mailbox: "sent", uid: 0, seen: true, receivedAt: new Date(), source } as const;
      const entry = await parseMail(sent, address);
      entries = mergeEntries(entries, [entry]);
      const message = toMessage(entry);
      emit({ type: "message", message });
      return message;
    },
    async search(query) {
      const found = mergeEntries([], await parseAll(await store.search(query)));
      return found
        .map(toMessage)
        .toSorted((a: Message, b: Message) => b.sentAt.getTime() - a.sentAt.getTime());
    },
    subscribe(listener) {
      listeners.add(listener);
      stopWatching ??= store.watchInbox(
        (mail) => {
          deliver(mail).catch((error: unknown) => emit({ type: "error", error: asError(error) }));
        },
        (error) => emit({ type: "error", error }),
      );
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopWatching?.();
        stopWatching = undefined;
      };
    },
    async close() {
      stopWatching?.();
      stopWatching = undefined;
      listeners.clear();
      sender.close();
      await store.close();
    },
  };
}
