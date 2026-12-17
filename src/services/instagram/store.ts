import { chatId, messageId, type Chat, type ChatId, type Message } from "../../core/types.ts";
import type { LiveMessage } from "./realtime/lightspeed.ts";
import type { IgItem, IgThread, IgUser } from "./wire.ts";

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
  /** Learns the owner's realtime sender id from the inbox `viewer`. */
  viewer(user: IgUser | undefined): void;
  /**
   * Records a message the realtime socket pushed. `unknown` means no loaded thread has its key, so
   * the inbox must be read once to learn it.
   */
  live(
    message: LiveMessage,
  ): { readonly kind: "new"; readonly message: Message } | { readonly kind: "seen" | "unknown" };
  search(query: string): readonly Message[];
}

export function createThreadStore(viewerPk: string): ThreadStore {
  const threads = new Map<string, CachedThread>();
  const seen = new Set<string>();
  /** Thread, sender and millisecond of every item, which the REST and realtime ids both share. */
  const stamps = new Set<string>();
  const byKey = new Map<string, string>();
  const pkByFbid = new Map<string, string>();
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

  const stampOf = (threadId: string, item: IgItem): string =>
    `${threadId}:${item.userId}:${item.sentAt.getTime()}`;
  const remember = (threadId: string, item: IgItem): void => {
    seen.add(item.id);
    stamps.add(stampOf(threadId, item));
  };

  const absorb = (thread: IgThread): void => {
    const items = threads.get(thread.id)?.items ?? new Map<string, IgItem>();
    for (const item of thread.items) items.set(item.id, item);
    if (thread.key !== undefined) byKey.set(thread.key, thread.id);
    for (const user of thread.users) if (user.fbid !== undefined) pkByFbid.set(user.fbid, user.pk);
    const users = new Map(thread.users.map((user): [string, string] => [user.pk, user.name]));
    threads.set(thread.id, { title: thread.title, users, items });
  };

  const markAll = (list: readonly IgThread[]): void => {
    for (const thread of list) {
      absorb(thread);
      for (const item of thread.items) remember(thread.id, item);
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
      for (const item of thread.items) remember(thread.id, item);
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
          .filter(
            (item) =>
              !seen.has(item.id) &&
              !stamps.has(stampOf(thread.id, item)) &&
              item.sentAt.getTime() > historyUntil,
          )
          .map((item) => toMessage(thread.id, item));
      });
      for (const thread of list) for (const item of thread.items) remember(thread.id, item);
      return found.toSorted((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
    },
    sent(threadId, item) {
      remember(threadId, item);
      threads.get(threadId)?.items.set(item.id, item);
      return toMessage(threadId, item);
    },
    viewer(user) {
      if (user?.fbid !== undefined) pkByFbid.set(user.fbid, viewerPk);
    },
    live(pushed) {
      const threadId = byKey.get(pushed.threadKey);
      if (threadId === undefined) return { kind: "unknown" };
      const item: IgItem = {
        id: pushed.messageId,
        userId: pkByFbid.get(pushed.senderId) ?? pushed.senderId,
        sentAt: pushed.sentAt,
        text: pushed.text,
      };
      if (seen.has(item.id) || stamps.has(stampOf(threadId, item))) return { kind: "seen" };
      remember(threadId, item);
      threads.get(threadId)?.items.set(item.id, item);
      return { kind: "new", message: toMessage(threadId, item) };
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
