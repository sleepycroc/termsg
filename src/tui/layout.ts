import type { CursorPosition, LineEditor } from "./line-editor.ts";
import { cursorPosition } from "./line-editor.ts";
import type { LineText } from "./lines.ts";
import { fit, graphemes, wrapGraphemes, wrapText } from "./wrap.ts";

export const MIN_ROWS = 6;
export const MIN_COLUMNS = 20;
export const MAX_INPUT_ROWS = 5;
/** The header and the status line. */
const LINE_ROWS = 2;
/** Border and one column of padding on each side of the input box. */
const BOX_INSET = 2;
const BOX_BORDER_ROWS = 2;
const MIN_BODY_ROWS = 1;

export interface TerminalSize {
  readonly columns: number;
  readonly rows: number;
}

/** One row of the input box: the part of the prompt on it, then the typed text. */
export interface InputRow {
  readonly prompt: string;
  readonly text: string;
}

export interface InputLayout {
  readonly rows: readonly InputRow[];
  /** Edit point relative to the first shown row. */
  readonly cursor: CursorPosition;
}

/**
 * The prompt, one space and the line wrapped into `width`, showing at most `maxRows` rows:
 * the last ones, or the ones holding the edit point when it is further up.
 */
export function inputLayout(
  prompt: string,
  editor: LineEditor,
  width: number,
  maxRows: number,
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
      text: row.slice(promptChars).join(""),
    };
  });
  return { rows: shownRows, cursor: { x: cursor.x, y: cursor.y - first } };
}

export type FrameLayout =
  | { readonly kind: "tooSmall" }
  | {
      readonly kind: "full";
      readonly bodyHeight: number;
      readonly bodyWidth: number;
      readonly input: InputLayout;
      /** The real cursor in the full-height frame, inside the input box. */
      readonly cursor: CursorPosition;
    };

export function frameLayout(size: TerminalSize, prompt: string, editor: LineEditor): FrameLayout {
  if (size.rows < MIN_ROWS || size.columns < MIN_COLUMNS) return { kind: "tooSmall" };
  const maxInputRows = Math.min(
    MAX_INPUT_ROWS,
    size.rows - LINE_ROWS - MIN_BODY_ROWS - BOX_BORDER_ROWS,
  );
  const input = inputLayout(prompt, editor, size.columns - 2 * BOX_INSET, maxInputRows);
  const boxHeight = input.rows.length + BOX_BORDER_ROWS;
  const boxTop = size.rows - boxHeight;
  return {
    kind: "full",
    bodyHeight: size.rows - LINE_ROWS - boxHeight,
    bodyWidth: size.columns,
    input,
    cursor: { x: BOX_INSET + input.cursor.x, y: boxTop + 1 + input.cursor.y },
  };
}

/** Pads `rows` above up to `height`, so the last row sits right above the status line. */
export function anchoredBottom(rows: readonly LineText[], height: number): readonly LineText[] {
  const blank: LineText = { tone: "plain", text: "" };
  return [...Array.from({ length: Math.max(0, height - rows.length) }, () => blank), ...rows];
}

export function bodyRows(lines: readonly LineText[], width: number): readonly LineText[] {
  return lines.flatMap((line) => wrapText(line.text, width).map((text) => ({ ...line, text })));
}

/** Every part on one line; when they do not fit, the first one and how many more there are. */
export function statusLine(parts: readonly string[], width: number): string {
  const joined = parts.join(" · ");
  const [first = "", ...rest] = parts;
  if (Bun.stringWidth(joined) <= width || rest.length === 0) return fit(joined, width);
  const more = ` 외 ${rest.length}건`;
  return `${fit(first, Math.max(width - Bun.stringWidth(more), 1))}${more}`;
}
