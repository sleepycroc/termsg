/** `\r\n`, `\r` or `\n`; for `split` and `replace` only, since a global regex keeps state in `test`. */
export const LINE_BREAK = /\r\n?|\n/g;

/** Services report line breaks their own way; an echo matches whatever its breaks are. */
export const sameText = (a: string, b: string): boolean =>
  a.replace(LINE_BREAK, "\n") === b.replace(LINE_BREAK, "\n");
