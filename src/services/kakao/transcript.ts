import { messageId, type ChatId, type Message } from "../../core/types.ts";
import type { AxNode, Frame } from "../../platform/macos/ax-node.ts";
import { BUDGET, ROLE } from "./ax-map.ts";
import { tableRows } from "./chat-list.ts";
import { isClock, parseClock, parseDate } from "./time.ts";
import { findAll, findFirst, hasRole, textOf } from "./tree.ts";

export const ME = "나";
const MEDIA_TEXT = "[사진/이모티콘]";
const MEDIA_MIN_WIDTH = 60;

export interface Bubble {
  readonly sender: string;
  readonly text: string;
  readonly mine: boolean;
  readonly sentAt: Date;
}

type Side = "mine" | "theirs" | "center";

interface RawBubble {
  readonly text: string;
  readonly side: Side;
  readonly names: readonly string[];
  readonly clock: string | undefined;
}

/** Closer to the window's right edge is mine; near-equal margins are separator rows. */
export function sideOf(bubble: Frame, window: Frame): Side {
  const left = bubble.x - window.x;
  const right = window.x + window.width - (bubble.x + bubble.width);
  if (Math.abs(left - right) <= BUDGET.centerTolerance) return "center";
  return right < left ? "mine" : "theirs";
}

export function transcriptTable(window: AxNode): AxNode | undefined {
  return findFirst(window, hasRole(ROLE.table), { budget: BUDGET.window });
}

export function rowCount(window: AxNode): number {
  const table = transcriptTable(window);
  return table === undefined ? 0 : tableRows(table).length;
}

function readRow(row: AxNode, window: Frame): RawBubble[] | { readonly date: Date } {
  const nodes = findAll(row, () => true, { budget: BUDGET.row, skipInside: [ROLE.textArea] });
  const texts = nodes.filter(hasRole(ROLE.textArea));
  const labels = nodes
    .filter(hasRole(ROLE.staticText))
    .map(textOf)
    .filter((t) => t !== "");
  const clock = labels.find(isClock);
  const names = labels.filter((label) => label !== clock);
  if (texts.length === 0) {
    const date = labels.map(parseDate).find((parsed) => parsed !== undefined);
    if (date !== undefined) return { date };
  }
  const media = nodes.filter(
    (node) => hasRole(ROLE.image)(node) && (node.frame()?.width ?? 0) >= MEDIA_MIN_WIDTH,
  );
  const sources = texts.length > 0 ? texts : media.slice(0, 1);
  return sources.flatMap((node): RawBubble[] => {
    const frame = node.frame();
    if (frame === undefined) return [];
    const text = texts.length > 0 ? textOf(node) : MEDIA_TEXT;
    return [{ text, side: sideOf(frame, window), names, clock }];
  });
}

/**
 * Times are shown on the last bubble of a minute, so earlier ones take the next shown
 * time; trailing bubbles with none after them take the previous one.
 */
function fillTimes(clocks: readonly (Date | undefined)[], fallback: Date): Date[] {
  const backward: (Date | undefined)[] = [];
  let next: Date | undefined;
  for (let index = clocks.length - 1; index >= 0; index -= 1) {
    next = clocks[index] ?? next;
    backward[index] = next;
  }
  let previous: Date | undefined;
  return backward.map((time) => {
    previous = time ?? previous;
    return previous ?? fallback;
  });
}

/** Parses the last `lastRows` rows of a chat window, oldest first. */
export function readTranscript(window: AxNode, lastRows: number, now: Date): Bubble[] {
  const frame = window.frame();
  const table = transcriptTable(window);
  if (frame === undefined || table === undefined) return [];
  let day = now;
  let lastSender = "";
  const parsed: { sender: string; text: string; mine: boolean; clock: Date | undefined }[] = [];
  for (const row of tableRows(table).slice(-lastRows)) {
    const read = readRow(row, frame);
    if (!Array.isArray(read)) {
      day = read.date;
      continue;
    }
    for (const bubble of read) {
      if (bubble.side === "center") continue;
      const mine = bubble.side === "mine";
      if (!mine) lastSender = bubble.names[0] ?? lastSender;
      const clock = bubble.clock === undefined ? undefined : parseClock(bubble.clock, day);
      parsed.push({ sender: mine ? ME : lastSender, text: bubble.text, mine, clock });
    }
  }
  const times = fillTimes(
    parsed.map((bubble) => bubble.clock),
    now,
  );
  return parsed.map((bubble, index) => ({
    sender: bubble.sender,
    text: bubble.text,
    mine: bubble.mine,
    sentAt: times[index] ?? now,
  }));
}

/** Content key used to align two reads of the same chat. */
export function bubbleKey(bubble: Bubble): string {
  return `${bubble.mine ? ">" : "<"}${bubble.sender}\u001f${bubble.text}`;
}

/** Ids derive from content and minute, numbered when identical bubbles repeat. */
export function toMessages(id: ChatId, bubbles: readonly Bubble[]): Message[] {
  const seen = new Map<string, number>();
  return bubbles.map((bubble) => {
    const key = minuteKey(bubble);
    const ordinal = (seen.get(key) ?? 0) + 1;
    seen.set(key, ordinal);
    return messageOf(id, bubble, ordinal);
  });
}

function minuteKey(bubble: Bubble): string {
  return `${bubbleKey(bubble)}\u001f${Math.floor(bubble.sentAt.getTime() / 60_000)}`;
}

export function messageOf(id: ChatId, bubble: Bubble, ordinal = 1): Message {
  return {
    service: "kakao",
    chatId: id,
    id: messageId(`${id}/${Bun.hash(minuteKey(bubble)).toString(36)}-${ordinal}`),
    sender: bubble.sender,
    fromMe: bubble.mine,
    text: bubble.text,
    sentAt: bubble.sentAt,
  };
}
