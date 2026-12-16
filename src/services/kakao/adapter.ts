import type { Adapter, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { AdapterEvent, Chat, ChatId, Message } from "../../core/types.ts";
import { BUDGET } from "./ax-map.ts";
import { ChatIds, type ChatRef } from "./chat-ids.ts";
import { scanChatList } from "./chat-list.ts";
import { openChat } from "./open-chat.ts";
import { sendText } from "./send.ts";
import { KakaoSession, type KakaoApp, type KakaoDeps } from "./session.ts";
import { ME, messageOf, readTranscript, rowCount, toMessages } from "./transcript.ts";
import { KakaoWatcher, listMessage, type ChatSnapshot, type Snapshot } from "./watch.ts";
import { windowTitle } from "./windows.ts";

const WHOLE_TRANSCRIPT = Number.MAX_SAFE_INTEGER;

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function createKakaoAdapter(deps: KakaoDeps): Adapter {
  const session = new KakaoSession(deps);
  const watcher = new KakaoWatcher();
  const listeners = new Set<(event: AdapterEvent) => void>();
  let chatIds: Promise<ChatIds> | undefined;
  let stopTimer: (() => void) | undefined;
  let polling = false;

  const ids = (): Promise<ChatIds> => {
    chatIds ??= ChatIds.load(deps.stateDir);
    return chatIds;
  };

  async function listed(kakao: KakaoApp): Promise<ChatSnapshot[]> {
    const rows = scanChatList(await session.chatList(kakao.app), deps.now());
    const assigned = await (await ids()).assign(rows.map((row) => row.title));
    return rows.flatMap((row, index) => {
      const id = assigned[index];
      return id === undefined ? [] : [{ id, ...row }];
    });
  }

  async function refOf(id: ChatId, kind: "unavailable" | "not_sent"): Promise<ChatRef> {
    const ref = (await ids()).resolve(id);
    if (ref === undefined) throw new AdapterError(kind, `unknown KakaoTalk chat: ${id}`);
    return ref;
  }

  async function snapshot(): Promise<Snapshot> {
    const kakao = await session.connect();
    const chats = await listed(kakao);
    const known = await ids();
    const windows = session.windows.chatWindows(kakao.app).flatMap((window) => {
      const id = known.idFor(windowTitle(window));
      return id === undefined
        ? []
        : [
            {
              id,
              rows: rowCount(window),
              readTail: () => readTranscript(window, BUDGET.watchRows, deps.now()),
            },
          ];
    });
    return { chats, windows };
  }

  async function tick(): Promise<void> {
    if (polling) return;
    polling = true;
    try {
      const messages = watcher.step(await snapshot(), deps.now());
      for (const message of messages)
        for (const listener of listeners) listener({ type: "message", message });
    } catch (error) {
      // The timer is a top-level boundary: every failure reaches listeners as an event.
      for (const listener of listeners) listener({ type: "error", error: asError(error) });
    } finally {
      polling = false;
    }
  }

  return {
    async listChats(): Promise<Chat[]> {
      const chats = await listed(await session.connect());
      return chats.map((chat): Chat => ({
        service: "kakao",
        id: chat.id,
        title: chat.title,
        unread: chat.unread,
        ...(chat.preview === "" ? {} : { lastMessage: listMessage(chat, deps.now()) }),
      }));
    },

    async fetchMessages(id: ChatId, page: MessagePage): Promise<Message[]> {
      const ref = await refOf(id, "unavailable");
      const window = await openChat(session, await session.connect(), ref);
      const messages = toMessages(id, readTranscript(window, WHOLE_TRANSCRIPT, deps.now()));
      const end =
        page.before === undefined
          ? messages.length
          : messages.findIndex((message) => message.id === page.before);
      return end < 0 ? [] : messages.slice(Math.max(0, end - page.limit), end);
    },

    async send(id: ChatId, text: string): Promise<Message> {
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
      const sent = toMessages(id, readTranscript(window, BUDGET.watchRows, now))
        .filter((message) => message.fromMe && message.text === text)
        .at(-1);
      return sent ?? messageOf(id, { sender: ME, text, mine: true, sentAt: now });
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
