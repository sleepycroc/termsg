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
 * Hard-wraps graphemes into rows of at most `width` columns. A wide character that would
 * straddle the right edge starts the next row, as it does in the terminal. A line break ends
 * its row (it stays as that row's last grapheme) and the next grapheme starts a new one.
 */
export function wrapGraphemes(chars: readonly string[], width: number): Wrapped {
  const rows: string[][] = [];
  let row: string[] = [];
  let x = 0;
  for (const char of chars) {
    const charWidth = Bun.stringWidth(char);
    if (x > 0 && x + charWidth > width) {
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
