import { messageId, type ChatId, type Message } from "../../core/types.ts";
import type { AxNode, Frame } from "../../platform/macos/ax-node.ts";
import { BUDGET, ROLE } from "./ax-map.ts";
import { isClock, parseClock, parseDate } from "./time.ts";
import { findAll, hasRole, textOf } from "./tree.ts";

export const ME = "나";
const MEDIA_TEXT = "[사진/이모티콘]";
const MEDIA_MIN_WIDTH = 60;

export interface Bubble {
  readonly sender: string;
  readonly text: string;
  readonly mine: boolean;
  readonly sentAt: Date;
  /** Whether `sentAt`'s calendar day came from a date row (else it is today's). */
  readonly dated: boolean;
}

interface Stamp {
  readonly at: Date;
  readonly dated: boolean;
}

type Side = "mine" | "theirs" | "center";

interface RawBubble {
  readonly text: string;
  readonly side: Side;
  readonly names: readonly string[];
  readonly clock: string | undefined;
}

/** What a read that starts mid-transcript carries in from the rows above it. */
export interface ReadContext {
  readonly frame: Frame;
  readonly now: Date;
  /** The last date row's day above the first row, when known. */
  readonly day: Date | undefined;
  /** Sender of nameless bubbles before the first named one. */
  readonly sender: string;
}

export interface RowsRead {
  readonly bubbles: Bubble[];
  /** The day in effect after each row read. */
  readonly days: readonly (Date | undefined)[];
}

/** Closer to the window's right edge is mine; near-equal margins are separator rows. */
export function sideOf(bubble: Frame, window: Frame): Side {
  const left = bubble.x - window.x;
  const right = window.x + window.width - (bubble.x + bubble.width);
  if (Math.abs(left - right) <= BUDGET.centerTolerance) return "center";
  return right < left ? "mine" : "theirs";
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

export function rowDate(row: AxNode, window: Frame): Date | undefined {
  const read = readRow(row, window);
  return Array.isArray(read) ? undefined : read.date;
}

/**
 * Times are shown on the last bubble of a minute, so earlier ones take the next shown
 * time; trailing bubbles with none after them take the previous one.
 */
function fillTimes(clocks: readonly (Stamp | undefined)[], fallback: Stamp): Stamp[] {
  const backward: (Stamp | undefined)[] = [];
  let next: Stamp | undefined;
  for (let index = clocks.length - 1; index >= 0; index -= 1) {
    next = clocks[index] ?? next;
    backward[index] = next;
  }
  let previous: Stamp | undefined;
  return backward.map((time) => {
    previous = time ?? previous;
    return previous ?? fallback;
  });
}

export function readRows(rows: readonly AxNode[], context: ReadContext): RowsRead {
  let day = context.day;
  let lastSender = context.sender;
  const days: (Date | undefined)[] = [];
  const parsed: { sender: string; text: string; mine: boolean; clock: Stamp | undefined }[] = [];
  for (const row of rows) {
    const read = readRow(row, context.frame);
    if (Array.isArray(read)) {
      for (const bubble of read) {
        if (bubble.side === "center") continue;
        const mine = bubble.side === "mine";
        if (!mine) lastSender = bubble.names[0] ?? lastSender;
        const at =
          bubble.clock === undefined ? undefined : parseClock(bubble.clock, day ?? context.now);
        const clock = at === undefined ? undefined : { at, dated: day !== undefined };
        parsed.push({ sender: mine ? ME : lastSender, text: bubble.text, mine, clock });
      }
    } else {
      day = read.date;
    }
    days.push(day);
  }
  const fallback = { at: context.now, dated: false };
  const times = fillTimes(
    parsed.map((bubble) => bubble.clock),
    fallback,
  );
  const bubbles = parsed.map((bubble, index): Bubble => {
    const time = times[index] ?? fallback;
    const { sender, text, mine } = bubble;
    return { sender, text, mine, sentAt: time.at, dated: time.dated };
  });
  return { bubbles, days };
}

/**
 * Content key used to align two reads of the same chat. The sender is left out: a read
 * that starts mid-transcript may not see the name above a bubble.
 */
export function bubbleKey(bubble: Bubble): string {
  return `${bubble.mine ? ">" : "<"}${bubble.text}`;
}

/** The shown minute, on its calendar day when a date row told it. */
function minuteStamp({ sentAt, dated }: Bubble): string {
  const minute = `${sentAt.getHours() * 60 + sentAt.getMinutes()}`;
  return dated
    ? `${sentAt.getFullYear()}-${sentAt.getMonth() + 1}-${sentAt.getDate()} ${minute}`
    : minute;
}

function idKey(bubble: Bubble): string {
  return `${bubbleKey(bubble)}\u001f${minuteStamp(bubble)}`;
}

/**
 * Ids derive from direction, text, the shown clock minute and its day. Reads find the
 * nearest date row above them, so only a transcript without any date row gives
 * date-free ids. Identical bubbles within one run of the same minute are numbered, so
 * a read starting earlier gives the same ids.
 */
export function toMessages(id: ChatId, bubbles: readonly Bubble[]): Message[] {
  let minute: string | undefined;
  let run = new Map<string, number>();
  return bubbles.map((bubble) => {
    const at = minuteStamp(bubble);
    if (at !== minute) {
      minute = at;
      run = new Map();
    }
    const key = idKey(bubble);
    const ordinal = (run.get(key) ?? 0) + 1;
    run.set(key, ordinal);
    return messageOf(id, bubble, ordinal);
  });
}

export function messageOf(id: ChatId, bubble: Bubble, ordinal = 1): Message {
  return {
    service: "kakao",
    chatId: id,
    id: messageId(`${id}/${Bun.hash(idKey(bubble)).toString(36)}-${ordinal}`),
    sender: bubble.sender,
    fromMe: bubble.mine,
    text: bubble.text,
    sentAt: bubble.sentAt,
  };
}
