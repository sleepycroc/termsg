import type { Key } from "ink";

/** The input line: text as grapheme clusters, so one Korean syllable is one cursor step. */
export interface LineEditor {
  readonly chars: readonly string[];
  /** Index into `chars`; `chars.length` means after the last character. */
  readonly cursor: number;
}

export type KeyAction =
  | { readonly kind: "edit"; readonly editor: LineEditor }
  | { readonly kind: "submit"; readonly lines: readonly string[]; readonly editor: LineEditor }
  | { readonly kind: "quit" }
  | { readonly kind: "ignore" };

export const emptyEditor: LineEditor = { chars: [], cursor: 0 };

const segmenter = new Intl.Segmenter();

function graphemes(text: string): readonly string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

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
  let x = 0;
  let y = 0;
  for (const char of [...graphemes(`${prompt} `), ...editor.chars.slice(0, editor.cursor)]) {
    const width = Bun.stringWidth(char);
    if (x > 0 && x + width > columns) {
      x = 0;
      y += 1;
    }
    x += width;
  }
  return x >= columns ? { x: 0, y: y + 1 } : { x, y };
}

export function insert(editor: LineEditor, text: string): LineEditor {
  const added = graphemes(text).filter(isPrintable);
  return {
    chars: editor.chars.toSpliced(editor.cursor, 0, ...added),
    cursor: editor.cursor + added.length,
  };
}

export function backspace(editor: LineEditor): LineEditor {
  if (editor.cursor === 0) return editor;
  return { chars: editor.chars.toSpliced(editor.cursor - 1, 1), cursor: editor.cursor - 1 };
}

export function deleteForward(editor: LineEditor): LineEditor {
  return { ...editor, chars: editor.chars.toSpliced(editor.cursor, 1) };
}

export function moveTo(editor: LineEditor, cursor: number): LineEditor {
  return { ...editor, cursor: Math.min(Math.max(cursor, 0), editor.chars.length) };
}

/** Maps one keypress from Ink onto the line. Up/Down do nothing: nothing is picked by arrows. */
export function applyKey(editor: LineEditor, input: string, key: Key): KeyAction {
  const edit = (next: LineEditor): KeyAction => ({ kind: "edit", editor: next });
  if (key.ctrl && input === "c") return { kind: "quit" };
  if (key.return) return { kind: "submit", lines: [textOf(editor)], editor: emptyEditor };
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
  return {
    kind: "submit",
    lines: [textOf(insert(editor, first)), ...middle],
    editor: insert(emptyEditor, tail),
  };
}
