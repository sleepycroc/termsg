import type { Output } from "../core/navigation.ts";
import { assertNever, type ChatId, type ServiceId } from "../core/types.ts";
import { outputLines, type LineText } from "./lines.ts";

/**
 * One block of the append-only transcript. `intro` is the termsg header, `user` a submitted
 * line, and `output` what one navigator step printed. Entries never change once appended.
 */
export type TranscriptEntry =
  | { readonly id: number; readonly kind: "intro" }
  | { readonly id: number; readonly kind: "user"; readonly text: string }
  | { readonly id: number; readonly kind: "output"; readonly lines: readonly LineText[] };

export type EntryBody =
  | { readonly kind: "user"; readonly text: string }
  | { readonly kind: "output"; readonly lines: readonly LineText[] };

export const introEntry: TranscriptEntry = { id: 0, kind: "intro" };

export function appendEntry(
  entries: readonly TranscriptEntry[],
  body: EntryBody,
): readonly TranscriptEntry[] {
  return [...entries, { ...body, id: entries.length }];
}

/** The entry one step's outputs make, or none when the step printed nothing. */
export function stepBody(outputs: readonly Output[]): EntryBody | undefined {
  const lines = outputs.flatMap(outputLines);
  return lines.length === 0 ? undefined : { kind: "output", lines };
}

/** Unread counts per chat as last shown; opening a chat reads it, a notification adds one. */
export type Unread = ReadonlyMap<string, number>;

const serviceKey = (service: ServiceId): string => `${service}\u0000`;
const chatKey = (service: ServiceId, id: ChatId): string => `${serviceKey(service)}${id}`;

export function trackUnread(unread: Unread, output: Output): Unread {
  switch (output.kind) {
    case "chatList":
    case "candidates": {
      const next = new Map(unread);
      for (const { chat } of output.entries) next.set(chatKey(chat.service, chat.id), chat.unread);
      return next;
    }
    case "header": {
      const { view } = output;
      if (view.kind !== "chat") return unread;
      return new Map(unread).set(chatKey(view.service, view.chat.id), 0);
    }
    case "notification": {
      const key = chatKey(output.message.service, output.message.chatId);
      return new Map(unread).set(key, (unread.get(key) ?? 0) + 1);
    }
    case "results":
    case "block":
    case "message":
    case "notice":
    case "error":
    case "help":
      return unread;
    default:
      return assertNever(output);
  }
}

/** Without the counts of `service`, whose chats left with its disconnect. */
export function forgetUnread(unread: Unread, service: ServiceId): Unread {
  return new Map([...unread].filter(([key]) => !key.startsWith(serviceKey(service))));
}

export const unreadTotal = (unread: Unread): number =>
  [...unread.values()].reduce((sum, count) => sum + count, 0);
