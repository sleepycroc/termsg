import { commandHint } from "./input.ts";
import type { Notice, NumberedChat } from "./navigation.ts";
import { SERVICE_IDS, type Chat, type Message } from "./types.ts";

export type PickResult =
  | { readonly kind: "picked"; readonly chat: Chat }
  | { readonly kind: "ambiguous"; readonly candidates: readonly Chat[] }
  | { readonly kind: "noMatch" }
  | { readonly kind: "badNumber"; readonly number: number; readonly max: number };

export function parseNumber(text: string): number | undefined {
  return /^\d+$/.test(text) ? Number(text) : undefined;
}

export function pickByNumber<T>(items: readonly T[], number: number): T | undefined {
  return number >= 1 ? items[number - 1] : undefined;
}

function oneOrMany(matches: readonly Chat[]): PickResult | undefined {
  const [first, ...rest] = matches;
  if (first === undefined) return undefined;
  return rest.length === 0
    ? { kind: "picked", chat: first }
    : { kind: "ambiguous", candidates: matches };
}

/** A list number, else an exact title (case-insensitive), else a unique title substring. */
export function pickChat(chats: readonly Chat[], text: string): PickResult {
  const number = parseNumber(text);
  if (number !== undefined) {
    const chat = pickByNumber(chats, number);
    return chat === undefined
      ? { kind: "badNumber", number, max: chats.length }
      : { kind: "picked", chat };
  }
  const query = text.toLowerCase();
  return (
    oneOrMany(chats.filter((chat) => chat.title.toLowerCase() === query)) ??
    oneOrMany(chats.filter((chat) => chat.title.toLowerCase().includes(query))) ?? {
      kind: "noMatch",
    }
  );
}

/**
 * The chat a name after a service word picks: an exact title (case-insensitive) first, so a chat
 * named `2024` or a suffixed duplicate `엄마 (2)` opens by name; otherwise as `pickChat`.
 */
export function pickNamed(chats: readonly Chat[], text: string): PickResult {
  const query = text.toLowerCase();
  return (
    oneOrMany(chats.filter((chat) => chat.title.toLowerCase() === query)) ?? pickChat(chats, text)
  );
}

/** `fallback`, unless the unmatched plain `text` is a command typed without its `/`. */
export function hintOr(text: string, fallback: Notice): Notice {
  const command = commandHint(text);
  return command === undefined ? fallback : { code: "commandHint", query: text, command };
}

export function numbered(chats: readonly Chat[]): readonly NumberedChat[] {
  return chats.map((chat, index) => ({ number: index + 1, chat }));
}

function lastTime(chat: Chat): number {
  return chat.lastMessage?.sentAt.getTime() ?? Number.NEGATIVE_INFINITY;
}

/** Newest last message first; chats without messages last; ties by service order, then title. */
export function sortTimeline(chats: readonly Chat[]): readonly Chat[] {
  return chats.toSorted(
    (a, b) =>
      lastTime(b) - lastTime(a) ||
      SERVICE_IDS.indexOf(a.service) - SERVICE_IDS.indexOf(b.service) ||
      a.title.localeCompare(b.title),
  );
}

export function isMessageOf(chat: Chat, message: Message): boolean {
  return chat.service === message.service && chat.id === message.chatId;
}

/** Records a new message on its chat in place, so list numbers stay stable. */
export function applyIncoming(chats: readonly Chat[], message: Message): readonly Chat[] {
  return chats.map((chat) =>
    isMessageOf(chat, message)
      ? { ...chat, unread: chat.unread + (message.fromMe ? 0 : 1), lastMessage: message }
      : chat,
  );
}
