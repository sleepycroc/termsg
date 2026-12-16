import { messageId, type ChatId, type Message } from "../../core/types.ts";
import { bubbleKey, toMessages, type Bubble } from "./transcript.ts";

export interface ChatSnapshot {
  readonly id: ChatId;
  readonly title: string;
  readonly unread: number;
  readonly preview: string;
  readonly at: Date | undefined;
}

export interface WindowSnapshot {
  readonly id: ChatId;
  readonly rows: number;
  /** Walks the last rows; called only when `rows` changed. */
  readTail(): Bubble[];
}

export interface Snapshot {
  readonly chats: readonly ChatSnapshot[];
  readonly windows: readonly WindowSnapshot[];
}

interface Tail {
  readonly rows: number;
  readonly bubbles: readonly Bubble[];
}

/**
 * Index in `next` where bubbles unseen in `previous` start. Both are tails of the
 * same transcript, so a suffix of `previous` equals a prefix of `next`; the row
 * growth picks the right overlap when identical bubbles repeat.
 */
export function firstNewBubble(
  previous: readonly Bubble[],
  next: readonly Bubble[],
  grownRows: number,
): number {
  const before = previous.map(bubbleKey);
  const after = next.map(bubbleKey);
  const overlaps = (length: number): boolean =>
    length <= before.length &&
    after.slice(0, length).every((key, index) => key === before[before.length - length + index]);
  const expected = after.length - grownRows;
  if (grownRows > 0 && expected >= 0 && overlaps(expected)) return expected;
  for (let length = Math.min(before.length, after.length); length > 0; length -= 1) {
    if (overlaps(length)) return length;
  }
  return 0;
}

/** A chat list row's preview as a message (the list shows no sender, so the room title stands in). */
export function listMessage(chat: ChatSnapshot, now: Date): Message {
  const sentAt = chat.at ?? now;
  return {
    service: "kakao",
    chatId: chat.id,
    id: messageId(
      `${chat.id}/list-${Bun.hash(`${chat.preview}\u001f${sentAt.getTime()}`).toString(36)}`,
    ),
    sender: chat.title,
    fromMe: false,
    text: chat.preview,
    sentAt,
  };
}

/**
 * Turns successive snapshots into new messages. Open chat windows are diffed row by
 * row; chats without a window report their list preview when the unread count grows.
 * The first snapshot only sets the baseline.
 */
export class KakaoWatcher {
  readonly #tails = new Map<ChatId, Tail>();
  readonly #unread = new Map<ChatId, number>();
  #primed = false;

  step(snapshot: Snapshot, now: Date): Message[] {
    const found: Message[] = [];
    for (const window of snapshot.windows) {
      const previous = this.#tails.get(window.id);
      if (previous?.rows === window.rows) continue;
      const bubbles = window.readTail();
      if (previous !== undefined) {
        const start = firstNewBubble(previous.bubbles, bubbles, window.rows - previous.rows);
        found.push(...toMessages(window.id, bubbles).slice(start));
      }
      this.#tails.set(window.id, { rows: window.rows, bubbles });
    }
    const windowed = new Set(snapshot.windows.map((window) => window.id));
    for (const chat of snapshot.chats) {
      const previous = this.#unread.get(chat.id) ?? 0;
      if (this.#primed && !windowed.has(chat.id) && chat.unread > previous && chat.preview !== "") {
        found.push(listMessage(chat, now));
      }
      this.#unread.set(chat.id, chat.unread);
    }
    this.#primed = true;
    return found;
  }
}
