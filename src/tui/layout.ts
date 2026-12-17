import type { CursorPosition, LineEditor } from "./line-editor.ts";
import { cursorPosition } from "./line-editor.ts";
import { fit, graphemes, wrapGraphemes } from "./wrap.ts";

export const MAX_INPUT_ROWS = 5;

export interface TerminalSize {
  readonly columns: number;
  readonly rows: number;
}

/**
 * Every live-region line and every user-block line is one column narrower than the terminal,
 * so nothing is written into the last column, where the terminal would hold a pending wrap.
 */
export const lineWidth = (columns: number): number => Math.max(columns - 1, 1);

/** One row of the editor: the part of the prompt on it, then the typed text (no line break). */
export interface InputRow {
  readonly prompt: string;
  readonly text: string;
}

export interface InputLayout {
  readonly rows: readonly InputRow[];
  /** Edit point relative to the first shown row. */
  readonly cursor: CursorPosition;
  readonly above: number;
  readonly below: number;
}

/**
 * The prompt, one space and the line wrapped into `width`, showing at most `maxRows` rows:
 * the last ones, or the ones holding the edit point when it is further up.
 */
export function inputLayout(
  prompt: string,
  editor: LineEditor,
  width: number,
  maxRows = MAX_INPUT_ROWS,
): InputLayout {
  const promptLength = graphemes(prompt).length;
  const { rows } = wrapGraphemes([...graphemes(`${prompt} `), ...editor.chars], width);
  const cursor = cursorPosition(prompt, editor, width);
  const total = Math.max(rows.length, cursor.y + 1);
  const shown = Math.min(total, maxRows);
  const first = Math.min(total - shown, cursor.y);
  const starts = rows.map((_, index) =>
    rows.slice(0, index).reduce((sum, row) => sum + row.length, 0),
  );
  const shownRows = Array.from({ length: shown }, (_, offset): InputRow => {
    const index = first + offset;
    const row = rows[index] ?? [];
    const promptChars = Math.max(0, Math.min(row.length, promptLength - (starts[index] ?? 0)));
    return {
      prompt: row.slice(0, promptChars).join(""),
      text: row
        .slice(promptChars)
        .filter((char) => char !== "\n")
        .join(""),
    };
  });
  return {
    rows: shownRows,
    cursor: { x: cursor.x, y: cursor.y - first },
    above: first,
    below: total - first - shown,
  };
}

function rule(labels: readonly string[], width: number): string {
  if (labels.length === 0) return "─".repeat(width);
  const head = fit(`─── ${labels.join(" ─── ")} `, width);
  return head + "─".repeat(Math.max(0, width - Bun.stringWidth(head)));
}

const more = (arrow: "↑" | "↓", count: number): readonly string[] =>
  count > 0 ? [`${arrow} ${count} more`] : [];

export function topBorder(width: number, status: string | undefined, above: number): string {
  return rule([...(status === undefined ? [] : [status]), ...more("↑", above)], width);
}

/** `unseen` counts the transcript entries added below a fullscreen viewport scrolled up. */
export function bottomBorder(width: number, below: number, unseen = 0): string {
  return rule([...more("↓", below), ...(unseen > 0 ? [`↓ 새 메시지 ${unseen}`] : [])], width);
}

export interface FooterInfo {
  readonly location: string;
  readonly services: readonly string[];
  readonly unread: number;
  readonly version: string;
}

export function footerLines(info: FooterInfo, width: number): readonly [string, string] {
  const first = fit(`${info.location} • ${info.services.join(" · ")}`, width);
  const left = `안 읽음 ${info.unread}`;
  const gap = width - Bun.stringWidth(left) - Bun.stringWidth(info.version);
  const second = gap >= 1 ? left + " ".repeat(gap) + info.version : fit(left, width);
  return [first, second];
}
