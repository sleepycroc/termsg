const segmenter = new Intl.Segmenter();

/** `\r\n`, `\r` or `\n`; for `split` and `replace` only, since a global regex keeps state in `test`. */
export const LINE_BREAK = /\r\n?|\n/g;

export function graphemes(text: string): readonly string[] {
  return Array.from(segmenter.segment(text), (part) => part.segment);
}

export interface Wrapped {
  readonly rows: readonly (readonly string[])[];
  readonly endX: number;
}

/**
 * Hard-wraps graphemes into rows of at most `width` columns, or `nextWidth` for the rows after
 * the first. A wide character that would straddle the right edge starts the next row, as it
 * does in the terminal. A line break ends its row (it stays as that row's last grapheme) and the
 * next grapheme starts a new one.
 */
export function wrapGraphemes(chars: readonly string[], width: number, nextWidth = width): Wrapped {
  const rows: string[][] = [];
  let row: string[] = [];
  let x = 0;
  for (const char of chars) {
    const charWidth = Bun.stringWidth(char);
    if (x > 0 && x + charWidth > (rows.length === 0 ? width : nextWidth)) {
      rows.push(row);
      row = [];
      x = 0;
    }
    row.push(char);
    x += charWidth;
    if (char === "\n") {
      rows.push(row);
      row = [];
      x = 0;
    }
  }
  rows.push(row);
  return { rows, endX: x };
}

/** Below this many text columns, continuation rows give up the hanging indent. */
const MIN_INDENTED_WIDTH = 10;

/** Where the editor's rows wrap and where its edit point lands. */
export interface EditorWrap {
  /** The prompt, one space and the text; a line break stays as its row's last grapheme. */
  readonly rows: readonly (readonly string[])[];
  /** Index into the prompt, the space and the text at which each row starts. */
  readonly starts: readonly number[];
  /** Blank columns before the text on every row after the first. */
  readonly indent: number;
  /** Edit point in screen columns; `y` counts rows below the first. */
  readonly cursor: { readonly x: number; readonly y: number };
}

/**
 * The editor as drawn: `${prompt} ` and the text wrap at `width` on the first row, and every
 * later row starts under the text with a hanging indent and wraps at `width - indent`. When
 * that leaves fewer than ten columns, the indent is 0 and every row wraps at `width`.
 */
export function wrapEditor(
  prompt: string,
  chars: readonly string[],
  cursor: number,
  width: number,
): EditorWrap {
  const head = graphemes(`${prompt} `);
  const label = Bun.stringWidth(`${prompt} `);
  const indent = width - label < MIN_INDENTED_WIDTH ? 0 : label;
  const all = [...head, ...chars];
  const { rows } = wrapGraphemes(all, width, width - indent);
  const before = wrapGraphemes(all.slice(0, head.length + cursor), width, width - indent);
  const y = before.rows.length - 1;
  // A full row puts the edit point at the start of the next one, which may hold nothing yet.
  const full = before.endX >= (y === 0 ? width : width - indent);
  const shown = full && rows.length < y + 2 ? [...rows, []] : rows;
  let start = 0;
  return {
    rows: shown,
    starts: shown.map((row) => {
      const at = start;
      start += row.length;
      return at;
    }),
    indent,
    cursor: full ? { x: indent, y: y + 1 } : { x: before.endX + (y === 0 ? 0 : indent), y },
  };
}

export function wrapText(text: string, width: number): readonly string[] {
  return wrapGraphemes(graphemes(text), width).rows.map((row) => row.join(""));
}

/**
 * Wraps at spaces where it can, like Ink's `<Text>`, and hard-wraps a word wider than `width`.
 * The spaces a break falls on are dropped.
 */
export function wrapWords(text: string, width: number): readonly string[] {
  const rows: string[] = [];
  let row = "";
  for (const word of text.split(/(?<= )/)) {
    const bare = word.trimEnd();
    if (row !== "" && Bun.stringWidth(row + bare) > width) {
      rows.push(row.trimEnd());
      row = "";
    }
    const parts = wrapText(row + bare, width);
    rows.push(...parts.slice(0, -1));
    row = (parts.at(-1) ?? "") + word.slice(bare.length);
  }
  rows.push(row.trimEnd());
  return rows;
}

export function fit(text: string, width: number): string {
  if (Bun.stringWidth(text) <= width) return text;
  const [first = ""] = wrapText(text, Math.max(width - 1, 1));
  return `${first}…`;
}
