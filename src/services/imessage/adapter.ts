import type { Adapter, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import {
  chatId,
  messageId,
  type AdapterEvent,
  type Chat,
  type ChatId,
  type Message,
  type MessageId,
} from "../../core/types.ts";
import { HANDLE_SEPARATOR, type ChatDb, type ChatRow, type MessageRow } from "./chatdb.ts";
import type { ContactBook } from "./contacts.ts";
import { sendViaMessages, type Runner } from "./send.ts";
import { appleDate } from "./time.ts";
import { decodeAttributedBody } from "./typedstream.ts";

export const ME = "나";
export const POLL_INTERVAL_MS = 2000;

/** Calls `tick` repeatedly until the returned stop function runs. */
export type Ticker = (tick: () => void) => () => void;

export const intervalTicker: Ticker = (tick) => {
  const handle = setInterval(tick, POLL_INTERVAL_MS);
  return () => clearInterval(handle);
};

export interface ImessageDeps {
  readonly db: ChatDb;
  readonly contacts: ContactBook;
  readonly run: Runner;
  readonly ticker: Ticker;
}

function rowText(row: MessageRow): string {
  if (row.text !== null) return row.text;
  return row.body === null ? "" : (decodeAttributedBody(row.body) ?? "");
}

function rowidOf(id: MessageId): number | undefined {
  const rowid = Number(id);
  return Number.isSafeInteger(rowid) ? rowid : undefined;
}

export function createImessageAdapter({ db, contacts, run, ticker }: ImessageDeps): Adapter {
  const listeners = new Set<(event: AdapterEvent) => void>();
  let stopTicker: (() => void) | undefined;
  /** The newest ROWID already seen; set on the first subscribe and kept across re-subscribes. */
  let watermark: number | undefined;

  const toMessage = (row: MessageRow): Message => {
    const fromMe = row.fromMe !== 0;
    return {
      service: "imessage",
      chatId: chatId(row.chatGuid),
      id: messageId(String(row.rowid)),
      sender: fromMe ? ME : contacts.name(row.handle ?? row.chatGuid),
      fromMe,
      text: rowText(row),
      sentAt: appleDate(row.date),
    };
  };

  const title = (row: ChatRow): string => {
    if (row.displayName !== null && row.displayName.trim() !== "") return row.displayName;
    const handles = row.handles?.split(HANDLE_SEPARATOR).filter((h) => h !== "") ?? [];
    if (handles.length > 0) return handles.map((h) => contacts.name(h)).join(", ");
    return contacts.name(row.identifier ?? row.guid);
  };

  const emit = (event: AdapterEvent): void => {
    for (const listener of listeners) listener(event);
  };

  const poll = (): void => {
    try {
      const floor = watermark ?? db.maxRowid();
      watermark = floor;
      for (const row of db.after(floor)) {
        watermark = Math.max(watermark, row.rowid);
        emit({ type: "message", message: toMessage(row) });
      }
    } catch (error) {
      emit({
        type: "error",
        error: new AdapterError("unavailable", "polling chat.db failed", { cause: error }),
      });
    }
  };

  return {
    async listChats() {
      const rows = db.chats();
      const lastIds = rows.flatMap((r) => (r.lastRowid === null ? [] : [r.lastRowid]));
      const last = new Map(db.messagesByRowid(lastIds).map((m) => [m.chatGuid, toMessage(m)]));
      return rows
        .map((row): Chat => {
          const chat: Chat = {
            service: "imessage",
            id: chatId(row.guid),
            title: title(row),
            unread: row.unread,
          };
          const lastMessage = last.get(row.guid);
          return lastMessage === undefined ? chat : { ...chat, lastMessage };
        })
        .toSorted(
          (a, b) => (b.lastMessage?.sentAt.getTime() ?? 0) - (a.lastMessage?.sentAt.getTime() ?? 0),
        );
    },
    async fetchMessages(id: ChatId, page: MessagePage) {
      const before = page.before === undefined ? Number.MAX_SAFE_INTEGER : rowidOf(page.before);
      if (before === undefined) return [];
      return db.page(id, page.limit, before).map(toMessage);
    },
    async send(id: ChatId, text: string) {
      const floor = db.maxRowid();
      await sendViaMessages(run, text, id);
      const written = db
        .after(floor)
        .find((row) => row.chatGuid === id && row.fromMe !== 0 && rowText(row) === text);
      if (written !== undefined) return toMessage(written);
      return {
        service: "imessage",
        chatId: id,
        id: messageId(`pending-${floor}`),
        sender: ME,
        fromMe: true,
        text,
        sentAt: new Date(),
      };
    },
    async search(query: string) {
      const needle = query.toLowerCase();
      const decoded = db.bodyOnly().filter((row) => rowText(row).toLowerCase().includes(needle));
      return [...db.searchText(query), ...decoded]
        .map(toMessage)
        .toSorted((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
    },
    subscribe(listener) {
      listeners.add(listener);
      if (stopTicker === undefined) {
        watermark ??= db.maxRowid();
        stopTicker = ticker(poll);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopTicker?.();
          stopTicker = undefined;
        }
      };
    },
    async close() {
      stopTicker?.();
      stopTicker = undefined;
      listeners.clear();
      db.close();
    },
  };
}
