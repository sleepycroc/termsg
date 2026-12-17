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
import { LINE_BREAK } from "../core/text.ts";
import { graphemes, wrapEditor } from "./wrap.ts";

/** The input: text as grapheme clusters, so one Korean syllable is one cursor step. */
export interface LineEditor {
  /** A line break is the grapheme `\n`; the next one starts a new row. */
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
  | { readonly kind: "submit"; readonly text: string; readonly editor: LineEditor }
  | { readonly kind: "quit" }
  | { readonly kind: "ignore" };

export const emptyEditor: LineEditor = { chars: [], cursor: 0, history: emptyHistory };

/** Whether Enter records the text in history, and whether the text is a secret shown as dots. */
export interface EditMode {
  readonly remember: boolean;
  readonly secret: boolean;
}

export const NORMAL_EDIT: EditMode = { remember: true, secret: false };

/** A secret as drawn: one `•` per grapheme, line breaks included, so rows and cursor follow the dots. */
export function masked(editor: LineEditor): LineEditor {
  return { ...editor, chars: editor.chars.map(() => "•") };
}

/** A move computed on the text as shown; a secret keeps its text and takes only the edit point. */
function moved(editor: LineEditor, shown: LineEditor, next: LineEditor): LineEditor {
  if (shown === editor) return next;
  return textOf(next) === textOf(shown) ? moveTo(editor, next.cursor) : editor;
}

/** Control characters never enter the text, except line breaks; IME commits arrive as plain text. */
function isInsertable(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return char === "\n" || (code >= 0x20 && code !== 0x7f);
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
 * Where the edit point lands on screen when the prompt, one space and the line are wrapped
 * into `columns` as the editor draws them (`wrapEditor`), hanging indent included.
 */
export function cursorPosition(
  prompt: string,
  editor: LineEditor,
  columns: number,
): CursorPosition {
  return wrapEditor(prompt, editor.chars, editor.cursor, columns).cursor;
}

/** Inserts `text` at the cursor with `\r\n` and `\r` turned into `\n`. */
export function insert(editor: LineEditor, text: string): LineEditor {
  const added = graphemes(text.replace(LINE_BREAK, "\n")).filter(isInsertable);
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

/** Where the line the cursor is on starts: just after the line break before it. */
const lineStart = (editor: LineEditor): number =>
  editor.chars.lastIndexOf("\n", editor.cursor - 1) + 1;

/** Where the line the cursor is on ends: at the next line break, or the end of the text. */
function lineEnd(editor: LineEditor): number {
  const end = editor.chars.indexOf("\n", editor.cursor);
  return end === -1 ? editor.chars.length : end;
}

/** Shows a recalled entry; going back to an older one starts at its first character, like pi. */
function recalled(recall: Recall, place: "start" | "end"): LineEditor {
  const chars = graphemes(recall.text);
  return { chars, cursor: place === "start" ? 0 : chars.length, history: recall.history };
}

/** The rows as drawn, including the row the edit point is on. */
const visualRows = (editor: LineEditor, geometry: Geometry) =>
  wrapEditor(geometry.prompt, editor.chars, editor.cursor, geometry.width);

/** Moves the edit point one visual row up or down, keeping its screen column where it can. */
function moveRow(editor: LineEditor, geometry: Geometry, step: -1 | 1): LineEditor {
  const { rows, starts, indent, cursor } = visualRows(editor, geometry);
  const { x, y } = cursor;
  const target = y + step;
  const row = rows[target] ?? [];
  const start = starts[target] ?? 0;
  let offset = 0;
  // Rows after the first begin under the text, `indent` columns in.
  let column = target === 0 ? 0 : indent;
  while (offset < row.length && column + Bun.stringWidth(row[offset] ?? "") <= x) {
    column += Bun.stringWidth(row[offset] ?? "");
    offset += 1;
  }
  const inside = target < rows.length - 1 ? Math.min(offset, row.length - 1) : offset;
  const promptLength = graphemes(`${geometry.prompt} `).length;
  return moveTo(editor, start + Math.max(inside, 0) - promptLength);
}

function arrowUp(editor: LineEditor, geometry: Geometry): LineEditor {
  if (visualRows(editor, geometry).cursor.y > 0) return moveRow(editor, geometry, -1);
  const mayRecall = editor.chars.length === 0 || isBrowsing(editor.history) || editor.cursor === 0;
  if (!mayRecall) return moveTo(editor, 0);
  const recall = older(editor.history, textOf(editor));
  return recall === undefined ? editor : recalled(recall, "start");
}

function arrowDown(editor: LineEditor, geometry: Geometry): LineEditor {
  const { rows, cursor } = visualRows(editor, geometry);
  if (cursor.y < rows.length - 1) return moveRow(editor, geometry, 1);
  const recall = newer(editor.history);
  return recall === undefined ? moveTo(editor, editor.chars.length) : recalled(recall, "end");
}

const edit = (next: LineEditor): KeyAction => ({ kind: "edit", editor: next });

/**
 * Maps one keypress from Ink onto the text. Up/Down recall history or move the edit point.
 * Enter (and Ctrl+Enter) submits; Shift+Enter, Alt+Enter and Ctrl+J insert a line break, as
 * the kitty keyboard protocol or a legacy `\x1b\r` / `\n` reports them.
 */
export function applyKey(
  editor: LineEditor,
  input: string,
  key: Key,
  geometry: Geometry,
  mode: EditMode = NORMAL_EDIT,
): KeyAction {
  const shown = mode.secret ? masked(editor) : editor;
  if (key.ctrl && input === "c") return { kind: "quit" };
  if (key.return) return key.shift || key.meta ? edit(insert(editor, "\n")) : enter(editor, mode);
  // Ctrl+J under the kitty protocol; before the protocol it arrives as a plain `\n`.
  if (key.ctrl && input === "j") return edit(insert(editor, "\n"));
  if (key.upArrow) return edit(moved(editor, shown, arrowUp(shown, geometry)));
  if (key.downArrow) return edit(moved(editor, shown, arrowDown(shown, geometry)));
  if (key.backspace) return edit(backspace(editor));
  if (key.delete) return edit(deleteForward(editor));
  if (key.leftArrow) return edit(moveTo(editor, editor.cursor - 1));
  if (key.rightArrow) return edit(moveTo(editor, editor.cursor + 1));
  if (key.home || (key.ctrl && input === "a")) return edit(moveTo(editor, lineStart(shown)));
  if (key.end || (key.ctrl && input === "e")) return edit(moveTo(editor, lineEnd(shown)));
  if (key.ctrl || key.meta || input === "") return { kind: "ignore" };
  return typed(editor, input, mode);
}

/**
 * A chunk of text without bracketed paste: typing, an IME commit, or a paste in a terminal that
 * does not bracket it. Its line breaks are inserted, except that one trailing `\r` (or `\r\n`) is
 * Enter, so text typed with Enter in one write is still submitted.
 */
function typed(editor: LineEditor, input: string, mode: EditMode): KeyAction {
  const enterAtEnd = /\r\n?$/.exec(input);
  if (enterAtEnd === null) return edit(insert(editor, input));
  return enter(insert(editor, input.slice(0, enterAtEnd.index)), mode);
}

/**
 * Enter submits the whole text, unless a `\` is right before the cursor: for terminals without
 * Shift+Enter, that backslash becomes a line break instead (not in a secret, where it is data).
 * Only `mode.remember` records the text for ↑ recall.
 */
export function enter(editor: LineEditor, mode: EditMode = NORMAL_EDIT): KeyAction {
  if (!mode.secret && editor.chars[editor.cursor - 1] === "\\") {
    return edit(insert(backspace(editor), "\n"));
  }
  const text = textOf(editor);
  const history = mode.remember ? remember(editor.history, text) : stopBrowsing(editor.history);
  return { kind: "submit", text, editor: { ...emptyEditor, history } };
}
