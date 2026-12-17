import type { Adapter, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { AdapterEvent, Chat, ChatId, Message } from "../../core/types.ts";
import { BUDGET } from "./ax-map.ts";
import { ChatIds, type ChatRef } from "./chat-ids.ts";
import type { ChatListWindow } from "./chat-list.ts";
import type { ChatWindow } from "./chat-window.ts";
import { openChat } from "./open-chat.ts";
import { sendText } from "./send.ts";
import { KakaoSession, type KakaoDeps } from "./session.ts";
import { ME, messageOf, toMessages } from "./transcript.ts";
import { windowTitle } from "./tree.ts";
import { KakaoWatcher, listMessage, type ChatSnapshot, type Snapshot } from "./watch.ts";

interface ListCache {
  readonly signature: string;
  readonly chats: ChatSnapshot[];
  readonly ticks: number;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function failureKey(error: Error): string {
  return error instanceof AdapterError ? `${error.kind}:${error.message}` : error.message;
}

export function createKakaoAdapter(deps: KakaoDeps): Adapter {
  const session = new KakaoSession(deps);
  const watcher = new KakaoWatcher();
  const listeners = new Set<(event: AdapterEvent) => void>();
  let chatIds: Promise<ChatIds> | undefined;
  let stopTimer: (() => void) | undefined;
  let polling = false;
  let list: ListCache | undefined;
  let failing: string | undefined;

  const ids = (): Promise<ChatIds> => {
    chatIds ??= ChatIds.load(deps.stateDir);
    return chatIds;
  };

  const emit = (event: AdapterEvent): void => {
    for (const listener of listeners) listener(event);
  };

  async function listed(main: ChatListWindow): Promise<ChatSnapshot[]> {
    const rows = main.scan(deps.now());
    const assigned = await (await ids()).assign(rows.map((row) => row.title));
    return rows.flatMap((row, index) => {
      const id = assigned[index];
      return id === undefined ? [] : [{ id, ...row }];
    });
  }

  /** The chat list, parsed again only when its cheap signature changed or it went stale. */
  async function watchedList(main: ChatListWindow): Promise<ChatSnapshot[]> {
    const signature = main.signature();
    if (
      signature !== undefined &&
      signature === list?.signature &&
      list.ticks < BUDGET.listRescanTicks
    ) {
      list = { ...list, ticks: list.ticks + 1 };
      return list.chats;
    }
    const chats = await listed(main);
    list = signature === undefined ? undefined : { signature, chats, ticks: 0 };
    return chats;
  }

  async function refOf(id: ChatId, kind: "unavailable" | "not_sent"): Promise<ChatRef> {
    const ref = (await ids()).resolve(id);
    if (ref === undefined) throw new AdapterError(kind, `unknown KakaoTalk chat: ${id}`);
    return ref;
  }

  async function watchedId(window: ChatWindow): Promise<ChatId | undefined> {
    const bound = session.windows.idOf(window);
    if (bound !== undefined) return bound;
    const sole = (await ids()).soleIdFor(windowTitle(window.node));
    return sole !== undefined && session.windows.adopt(window, sole) ? sole : undefined;
  }

  async function snapshot(): Promise<Snapshot> {
    const kakao = await session.connect();
    const chats = await watchedList(await session.chatList(kakao.app));
    const now = deps.now();
    const windows = [];
    for (const window of session.windows.chats(kakao.app)) {
      const id = await watchedId(window);
      if (id === undefined) continue;
      const readTail = () => window.read(BUDGET.watchRows, now);
      windows.push({ id, rows: window.rowCount(), readTail });
    }
    return { chats, windows };
  }

  async function tick(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      const messages = watcher.step(await snapshot(), deps.now());
      failing = undefined;
      for (const message of messages) emit({ type: "message", message });
    } catch (error) {
      // The timer is a top-level boundary: a failure reaches listeners once, when it starts.
      const reported = asError(error);
      const key = failureKey(reported);
      if (key !== failing) emit({ type: "error", error: reported });
      failing = key;
    } finally {
      polling = false;
    }
  }

  return {
    async listChats(): Promise<Chat[]> {
      const kakao = await session.connect();
      const chats = await listed(await session.chatList(kakao.app));
      const known = await ids();
      // Later rooms sharing a title show its ` (2)`, ` (3)` … suffix, so a name tells them apart.
      const shown = (chat: ChatSnapshot): string => {
        const occurrence = known.resolve(chat.id)?.occurrence ?? 0;
        return occurrence === 0 ? chat.title : `${chat.title} (${occurrence + 1})`;
      };
      return chats.map((chat): Chat => ({
        service: "kakao",
        id: chat.id,
        title: shown(chat),
        unread: chat.unread,
        ...(chat.preview === "" ? {} : { lastMessage: listMessage(chat, deps.now()) }),
      }));
    },

    async fetchMessages(id: ChatId, page: MessagePage): Promise<Message[]> {
      const ref = await refOf(id, "unavailable");
      const window = await openChat(session, await session.connect(), ref);
      return window.page(id, page, deps.now());
    },

    async send(id: ChatId, text: string): Promise<Message> {
      if (text.includes("\u0000")) {
        throw new AdapterError(
          "not_sent",
          "the message contains a NUL character, which KakaoTalk cannot take",
        );
      }
      const ref = await refOf(id, "not_sent");
      const kakao = await session.connect();
      const window = await openChat(session, kakao, ref).catch((error: unknown) => {
        if (error instanceof AdapterError) {
          throw new AdapterError("not_sent", error.message, { cause: error });
        }
        throw error;
      });
      await sendText(session, kakao, window, text);
      const now = deps.now();
      const sent = toMessages(id, window.read(BUDGET.watchRows, now))
        .filter((message) => message.fromMe && message.text === text)
        .at(-1);
      return sent ?? messageOf(id, { sender: ME, text, mine: true, sentAt: now, dated: true });
    },

    subscribe(listener) {
      listeners.add(listener);
      stopTimer ??= deps.every(BUDGET.watchIntervalMs, tick);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopTimer?.();
          stopTimer = undefined;
        }
      };
    },

    async close() {
      stopTimer?.();
      stopTimer = undefined;
      listeners.clear();
    },
  };
}
