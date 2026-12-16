import type { MessagePage } from "../../core/adapter.ts";
import type { ChatId, Message } from "../../core/types.ts";
import type { AxNode, Frame } from "../../platform/macos/ax-node.ts";
import { KAKAO, ROLE } from "./ax-map.ts";
import { tableRows } from "./chat-list.ts";
import { readRows, rowDate, toMessages, type Bubble } from "./transcript.ts";
import { OUTSIDE_TABLES, findFirst, hasRole, revalidated, windowTitle } from "./tree.ts";

interface DayTrack {
  readonly first: AxNode;
  readonly days: readonly (Date | undefined)[];
}

interface Slice {
  readonly bubbles: Bubble[];
  readonly whole: boolean;
}

/** One open chat window, with its composer, transcript table and date context cached. */
export class ChatWindow {
  readonly node: AxNode;
  #composer: AxNode | undefined;
  #table: AxNode | undefined;
  #track: DayTrack | undefined;

  constructor(node: AxNode) {
    this.node = node;
  }

  composer(): AxNode | undefined {
    this.#composer = revalidated(this.#composer, ROLE.textArea, () =>
      findFirst(
        this.node,
        (node) =>
          node.string("AXRole") === ROLE.textArea &&
          node.string("AXDescription") === KAKAO.composerDescription,
        OUTSIDE_TABLES,
      ),
    );
    return this.#composer;
  }

  table(): AxNode | undefined {
    this.#table = revalidated(this.#table, ROLE.table, () =>
      findFirst(this.node, hasRole(ROLE.table), OUTSIDE_TABLES),
    );
    return this.#table;
  }

  rowCount(): number {
    const table = this.table();
    return table === undefined ? 0 : tableRows(table).length;
  }

  /** Bubbles of the last `lastRows` rows, oldest first. */
  read(lastRows: number, now: Date): Bubble[] {
    return this.#slice(lastRows, now).bubbles;
  }

  /** One page ending before `page.before`, read from the end in growing slices. */
  page(id: ChatId, page: MessagePage, now: Date): Message[] {
    for (let rows = Math.max(1, page.limit); ; rows *= 2) {
      const slice = this.#slice(rows, now);
      const messages = toMessages(id, slice.bubbles);
      const end =
        page.before === undefined
          ? messages.length
          : messages.findIndex((message) => message.id === page.before);
      if (end >= page.limit || slice.whole) {
        return end < 0 ? [] : messages.slice(Math.max(0, end - page.limit), end);
      }
    }
  }

  #slice(lastRows: number, now: Date): Slice {
    const frame = this.node.frame();
    const table = this.table();
    if (frame === undefined || table === undefined) return { bubbles: [], whole: true };
    const rows = tableRows(table);
    const start = Math.max(0, rows.length - lastRows);
    const day = this.#dayBefore(rows, start, frame);
    const read = readRows(rows.slice(start), { frame, now, day, sender: windowTitle(this.node) });
    const first = rows[start];
    if (first !== undefined) this.#track = { first, days: read.days };
    return { bubbles: read.bubbles, whole: start === 0 };
  }

  /**
   * The day above row `start`: walks up to the nearest date row, stopping early at a row
   * the previous read covered. The watch tail starts one row lower each time it grows,
   * so it walks up once per window and then reads the day from the saved track.
   */
  #dayBefore(rows: readonly AxNode[], start: number, frame: Frame): Date | undefined {
    const track = this.#track;
    const tracked = track === undefined ? -1 : rows.findIndex((row) => row.equals(track.first));
    for (let index = start - 1; index >= 0; index -= 1) {
      const offset = index - tracked;
      if (track !== undefined && tracked >= 0 && offset >= 0 && offset < track.days.length) {
        return track.days[offset];
      }
      const row = rows[index];
      const day = row === undefined ? undefined : rowDate(row, frame);
      if (day !== undefined) return day;
    }
    return undefined;
  }
}
