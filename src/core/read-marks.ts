import type { Chat, ChatId, Message, ServiceId } from "./types.ts";

/**
 * How many of a chat's unread messages the owner has already read in termsg.
 * Services keep counting a message as unread until their own app reads it, so
 * the navigator subtracts what was on screen while the chat was open.
 */
export interface ReadMark {
  readonly service: ServiceId;
  readonly chatId: ChatId;
  readonly count: number;
}

export type ReadMarks = readonly ReadMark[];

function isMarkOf(mark: ReadMark, chat: Pick<Chat, "service" | "id">): boolean {
  return mark.service === chat.service && mark.chatId === chat.id;
}

function countOf(marks: ReadMarks, chat: Pick<Chat, "service" | "id">): number {
  return marks.find((mark) => isMarkOf(mark, chat))?.count ?? 0;
}

function withCount(marks: ReadMarks, chat: Pick<Chat, "service" | "id">, count: number): ReadMarks {
  const rest = marks.filter((mark) => !isMarkOf(mark, chat));
  return count === 0 ? rest : [...rest, { service: chat.service, chatId: chat.id, count }];
}

export function markOpened(marks: ReadMarks, chat: Chat): ReadMarks {
  return withCount(marks, chat, countOf(marks, chat) + chat.unread);
}

export function markShown(marks: ReadMarks, message: Message): ReadMarks {
  if (message.fromMe) return marks;
  const chat = { service: message.service, id: message.chatId };
  return withCount(marks, chat, countOf(marks, chat) + 1);
}

/**
 * Subtracts the marks from freshly loaded counts. A mark above its chat's count
 * (read in the service's own app meanwhile) shrinks to that count.
 */
export function applyMarks(
  marks: ReadMarks,
  chats: readonly Chat[],
): { readonly chats: readonly Chat[]; readonly marks: ReadMarks } {
  const next = marks
    .map((mark) => {
      const chat = chats.find((candidate) => isMarkOf(mark, candidate));
      return chat === undefined ? mark : { ...mark, count: Math.min(mark.count, chat.unread) };
    })
    .filter((mark) => mark.count > 0);
  return {
    marks: next,
    chats: chats.map((chat) => {
      const read = countOf(next, chat);
      return read === 0 ? chat : { ...chat, unread: chat.unread - read };
    }),
  };
}
