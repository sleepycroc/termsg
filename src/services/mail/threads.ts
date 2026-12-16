import type { MessagePage } from "../../core/adapter.ts";
import { chatId, messageId, type Chat, type ChatId, type Message } from "../../core/types.ts";
import type { MailEntry } from "./parse.ts";

export function chatIdOf(entry: MailEntry): ChatId {
  return chatId(entry.counterpart.address);
}

export function toMessage(entry: MailEntry): Message {
  return {
    service: "mail",
    chatId: chatIdOf(entry),
    id: messageId(entry.key),
    sender: entry.sender,
    fromMe: entry.fromMe,
    text: entry.text,
    sentAt: entry.sentAt,
  };
}

export function mergeEntries(
  known: readonly MailEntry[],
  incoming: readonly MailEntry[],
): MailEntry[] {
  const byKey = new Map(known.map((entry) => [entry.key, entry]));
  for (const entry of incoming) byKey.set(entry.key, entry);
  return [...byKey.values()].toSorted((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
}

export function threadOf(entries: readonly MailEntry[], id: ChatId): MailEntry[] {
  return entries.filter((entry) => chatIdOf(entry) === id);
}

function titleOf(thread: readonly MailEntry[], address: string): string {
  const named = thread.findLast((entry) => entry.counterpart.name !== "");
  return named?.counterpart.name ?? address;
}

/** One chat per correspondent, newest conversation first. `entries` must be oldest first. */
export function groupChats(entries: readonly MailEntry[]): Chat[] {
  const threads = Map.groupBy(entries, chatIdOf);
  const chats = [...threads].flatMap(([id, thread]): Chat[] => {
    const last = thread.at(-1);
    if (last === undefined) return [];
    return [
      {
        service: "mail",
        id,
        title: titleOf(thread, last.counterpart.address),
        unread: thread.filter((entry) => !entry.fromMe && !entry.seen).length,
        lastMessage: toMessage(last),
      },
    ];
  });
  return chats.toSorted(
    (a, b) => (b.lastMessage?.sentAt.getTime() ?? 0) - (a.lastMessage?.sentAt.getTime() ?? 0),
  );
}

export function pageOf(messages: readonly Message[], page: MessagePage): Message[] {
  const end =
    page.before === undefined
      ? messages.length
      : messages.findIndex((message) => message.id === page.before);
  return end < 0 ? [] : messages.slice(Math.max(0, end - page.limit), end);
}
