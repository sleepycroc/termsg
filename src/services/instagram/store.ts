import { chatId, messageId, type Chat, type ChatId, type Message } from "../../core/types.ts";
import type { IgItem, IgThread } from "./wire.ts";

const ME = "나";

interface CachedThread {
  readonly title: string;
  readonly users: ReadonlyMap<string, string>;
  /** Accumulates every item loaded this session, for search. */
  readonly items: Map<string, IgItem>;
}

export interface ThreadStore {
  /** Records a full inbox listing; never reports its items as new. */
  chats(threads: readonly IgThread[]): readonly Chat[];
  /** Records a thread page the owner asked for; never reports its items as new. */
  page(thread: IgThread): readonly Message[];
  /** Records polled threads and returns, oldest first, the items not seen before. */
  fresh(threads: readonly IgThread[]): readonly Message[];
  /** Records an item this client sent so polling does not report it again. */
  sent(threadId: ChatId, item: IgItem): Message;
  search(query: string): readonly Message[];
}

export function createThreadStore(viewerPk: string): ThreadStore {
  const threads = new Map<string, CachedThread>();
  const seen = new Set<string>();
  let baselined = false;
  /** Items at or before the first inbox baseline are history, even if this session never saw them. */
  let historyUntil = Number.NEGATIVE_INFINITY;

  const toMessage = (threadId: string, item: IgItem): Message => {
    const fromMe = item.userId === viewerPk;
    const users = threads.get(threadId)?.users;
    return {
      service: "instagram",
      chatId: chatId(threadId),
      id: messageId(item.id),
      sender: fromMe ? ME : (users?.get(item.userId) ?? item.userId),
      fromMe,
      text: item.text,
      sentAt: item.sentAt,
    };
  };

  const absorb = (thread: IgThread): void => {
    const items = threads.get(thread.id)?.items ?? new Map<string, IgItem>();
    for (const item of thread.items) items.set(item.id, item);
    const users = new Map(thread.users.map((user): [string, string] => [user.pk, user.name]));
    threads.set(thread.id, { title: thread.title, users, items });
  };

  const markAll = (list: readonly IgThread[]): void => {
    for (const thread of list) {
      absorb(thread);
      for (const item of thread.items) seen.add(item.id);
    }
    if (baselined) return;
    baselined = true;
    const times = list.flatMap((thread) => thread.items.map((item) => item.sentAt.getTime()));
    historyUntil = Math.max(historyUntil, ...times);
  };

  return {
    chats(list) {
      markAll(list);
      return list.map((thread): Chat => {
        const last = thread.items.at(-1);
        const chat = {
          service: "instagram" as const,
          id: chatId(thread.id),
          title: thread.title,
          unread: thread.unread ? 1 : 0,
        };
        return last === undefined ? chat : { ...chat, lastMessage: toMessage(thread.id, last) };
      });
    },
    page(thread) {
      absorb(thread);
      for (const item of thread.items) seen.add(item.id);
      return thread.items.map((item) => toMessage(thread.id, item));
    },
    fresh(list) {
      if (!baselined) {
        markAll(list);
        return [];
      }
      const found = list.flatMap((thread) => {
        absorb(thread);
        return thread.items
          .filter((item) => !seen.has(item.id) && item.sentAt.getTime() > historyUntil)
          .map((item) => toMessage(thread.id, item));
      });
      for (const thread of list) for (const item of thread.items) seen.add(item.id);
      return found.toSorted((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    },
    sent(threadId, item) {
      seen.add(item.id);
      threads.get(threadId)?.items.set(item.id, item);
      return toMessage(threadId, item);
    },
    search(query) {
      const needle = query.toLowerCase();
      const hits = [...threads].flatMap(([threadId, thread]) => {
        const items = [...thread.items.values()];
        const latest = items.reduce<IgItem | undefined>(
          (best, item) => (best === undefined || item.sentAt > best.sentAt ? item : best),
          undefined,
        );
        return items
          .filter(
            (item) =>
              item.text.toLowerCase().includes(needle) ||
              (item === latest && thread.title.toLowerCase().includes(needle)),
          )
          .map((item) => toMessage(threadId, item));
      });
      return hits.toSorted((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
    },
  };
}
