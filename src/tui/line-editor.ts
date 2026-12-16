import type { Key } from "ink";
import {
  emptyHistory,
  isBrowsing,
  newer,
  older,
  remember,
  stopBrowsing,
  type History,
  type Recall,
} from "./history.ts";
import { graphemes, wrapGraphemes } from "./wrap.ts";

/** The input line: text as grapheme clusters, so one Korean syllable is one cursor step. */
export interface LineEditor {
  readonly chars: readonly string[];
  /** Index into `chars`; `chars.length` means after the last character. */
  readonly cursor: number;
  /** Submitted lines for ↑/↓ recall; it lives with the line so that edits can end browsing. */
  readonly history: History;
}

/** How the prompt and the line are wrapped on screen: what "visual line" means for ↑/↓. */
export interface Geometry {
  readonly prompt: string;
  readonly width: number;
}

export type KeyAction =
  | { readonly kind: "edit"; readonly editor: LineEditor }
  | { readonly kind: "submit"; readonly lines: readonly string[]; readonly editor: LineEditor }
  | { readonly kind: "quit" }
  | { readonly kind: "ignore" };

export const emptyEditor: LineEditor = { chars: [], cursor: 0, history: emptyHistory };

/** Control characters never enter the line; IME commits arrive as plain text and pass. */
function isPrintable(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return code >= 0x20 && code !== 0x7f;
}

export function textOf(editor: LineEditor): string {
  return editor.chars.join("");
}

export interface CursorPosition {
  readonly x: number;
  /** Rows below the first row of the input line. */
  readonly y: number;
}

/**
 * Where the edit point lands when the prompt, one space and the line are hard-wrapped into
 * `columns`. A wide character that would straddle the right edge starts the next row, as it
 * does both in Ink's `wrap="hard"` and in the terminal.
 */
export function cursorPosition(
  prompt: string,
  editor: LineEditor,
  columns: number,
): CursorPosition {
  const { rows, endX } = wrapGraphemes(
    [...graphemes(`${prompt} `), ...editor.chars.slice(0, editor.cursor)],
    columns,
  );
  const y = rows.length - 1;
  return endX >= columns ? { x: 0, y: y + 1 } : { x: endX, y };
}

export function insert(editor: LineEditor, text: string): LineEditor {
  const added = graphemes(text).filter(isPrintable);
  if (added.length === 0) return editor;
  return {
    chars: editor.chars.toSpliced(editor.cursor, 0, ...added),
    cursor: editor.cursor + added.length,
    history: stopBrowsing(editor.history),
  };
}

export function backspace(editor: LineEditor): LineEditor {
  if (editor.cursor === 0) return editor;
  return {
    chars: editor.chars.toSpliced(editor.cursor - 1, 1),
    cursor: editor.cursor - 1,
    history: stopBrowsing(editor.history),
  };
}

export function deleteForward(editor: LineEditor): LineEditor {
  if (editor.cursor >= editor.chars.length) return editor;
  return {
    ...editor,
    chars: editor.chars.toSpliced(editor.cursor, 1),
    history: stopBrowsing(editor.history),
  };
}

export function moveTo(editor: LineEditor, cursor: number): LineEditor {
  return { ...editor, cursor: Math.min(Math.max(cursor, 0), editor.chars.length) };
}

/** Shows a recalled entry; going back to an older one starts at its first character, like pi. */
function recalled(recall: Recall, place: "start" | "end"): LineEditor {
  const chars = graphemes(recall.text);
  return { chars, cursor: place === "start" ? 0 : chars.length, history: recall.history };
}

/** The rows of the prompt, one space and the line, plus the row the edit point is on. */
function visualRows(editor: LineEditor, geometry: Geometry) {
  const { rows } = wrapGraphemes(
    [...graphemes(`${geometry.prompt} `), ...editor.chars],
    geometry.width,
  );
  const { x, y } = cursorPosition(geometry.prompt, editor, geometry.width);
  return { rows: rows.length < y + 1 ? [...rows, []] : rows, x, y };
}

/** Moves the edit point one visual row up or down, keeping its screen column where it can. */
function moveRow(editor: LineEditor, geometry: Geometry, step: -1 | 1): LineEditor {
  const { rows, x, y } = visualRows(editor, geometry);
  const target = y + step;
  const row = rows[target] ?? [];
  const start = rows.slice(0, target).reduce((sum, earlier) => sum + earlier.length, 0);
  let offset = 0;
  let column = 0;
  while (offset < row.length && column + Bun.stringWidth(row[offset] ?? "") <= x) {
    column += Bun.stringWidth(row[offset] ?? "");
    offset += 1;
  }
  const inside = target < rows.length - 1 ? Math.min(offset, row.length - 1) : offset;
  const promptLength = graphemes(`${geometry.prompt} `).length;
  return moveTo(editor, start + Math.max(inside, 0) - promptLength);
}

function arrowUp(editor: LineEditor, geometry: Geometry): LineEditor {
  if (visualRows(editor, geometry).y > 0) return moveRow(editor, geometry, -1);
  const mayRecall = editor.chars.length === 0 || isBrowsing(editor.history) || editor.cursor === 0;
  if (!mayRecall) return moveTo(editor, 0);
  const recall = older(editor.history, textOf(editor));
  return recall === undefined ? editor : recalled(recall, "start");
}

function arrowDown(editor: LineEditor, geometry: Geometry): LineEditor {
  const { rows, y } = visualRows(editor, geometry);
  if (y < rows.length - 1) return moveRow(editor, geometry, 1);
  const recall = newer(editor.history);
  return recall === undefined ? moveTo(editor, editor.chars.length) : recalled(recall, "end");
}

/** Maps one keypress from Ink onto the line. Up/Down recall history or move the edit point. */
export function applyKey(
  editor: LineEditor,
  input: string,
  key: Key,
  geometry: Geometry,
): KeyAction {
  const edit = (next: LineEditor): KeyAction => ({ kind: "edit", editor: next });
  if (key.ctrl && input === "c") return { kind: "quit" };
  if (key.return) return submitted(editor, [textOf(editor)], "");
  if (key.upArrow) return edit(arrowUp(editor, geometry));
  if (key.downArrow) return edit(arrowDown(editor, geometry));
  if (key.backspace) return edit(backspace(editor));
  if (key.delete) return edit(deleteForward(editor));
  if (key.leftArrow) return edit(moveTo(editor, editor.cursor - 1));
  if (key.rightArrow) return edit(moveTo(editor, editor.cursor + 1));
  if (key.home || (key.ctrl && input === "a")) return edit(moveTo(editor, 0));
  if (key.end || (key.ctrl && input === "e")) return edit(moveTo(editor, editor.chars.length));
  if (key.ctrl || key.meta || input === "") return { kind: "ignore" };
  return /[\r\n]/.test(input) ? submitPasted(editor, input) : edit(insert(editor, input));
}

/** A chunk with line breaks (a paste, or text and Enter in one write) submits each finished line. */
function submitPasted(editor: LineEditor, input: string): KeyAction {
  const parts = input.split(/\r\n|\r|\n/);
  const tail = parts.pop() ?? "";
  const [first = "", ...middle] = parts;
  return submitted(editor, [textOf(insert(editor, first)), ...middle], tail);
}

/** A submit clears the line (keeping `tail`) and files each submitted line as its own entry. */
function submitted(editor: LineEditor, lines: readonly string[], tail: string): KeyAction {
  const history = lines.reduce(remember, editor.history);
  return { kind: "submit", lines, editor: insert({ ...emptyEditor, history }, tail) };
}
