import pkg from "../../package.json" with { type: "json" };
import { LINE_BREAK } from "../core/text.ts";
import { assertNever } from "../core/types.ts";
import type { Tone } from "./lines.ts";
import { COLORS } from "./theme.ts";
import type { TranscriptEntry } from "./transcript.ts";
import { wrapWords } from "./wrap.ts";

export const HINTS = [
  "/ 명령",
  "/도움 도움말",
  "//text 슬래시로 시작하는 메시지",
  "Shift+Enter 줄바꿈",
  "Ctrl+C 종료",
];

export interface Span {
  readonly text: string;
  readonly color: string;
  readonly bold: boolean;
}

/** One terminal row of the transcript; a row with a background fills the whole line width. */
export interface Row {
  readonly spans: readonly Span[];
  readonly background: string | undefined;
}

const TONES = {
  plain: { color: COLORS.text, bold: false },
  bold: { color: COLORS.text, bold: true },
  dim: { color: COLORS.dim, bold: false },
  muted: { color: COLORS.muted, bold: false },
  error: { color: COLORS.error, bold: false },
} as const satisfies Record<Tone, Omit<Span, "text">>;

const row = (spans: readonly Span[], background?: string): Row => ({ spans, background });
const blank = (background?: string): Row => row([], background);

/** Each line of `text` starts a new row and is word-wrapped on its own; an empty line stays a row. */
const wrapLines = (text: string, width: number): readonly string[] =>
  text.split(LINE_BREAK).flatMap((line) => wrapWords(line, width));

function wrapped(text: string, tone: Tone, width: number): readonly Row[] {
  return wrapLines(text, width).map((part) => row([{ text: part, ...TONES[tone] }]));
}

/**
 * The rows one entry takes at `width`, each starting with the blank row that separates it from
 * the entry above. Regular mode prints them once; fullscreen slices them into its viewport.
 */
export function entryRows(entry: TranscriptEntry, width: number): readonly Row[] {
  switch (entry.kind) {
    case "intro":
      return [
        blank(),
        row([
          { text: "termsg", color: COLORS.accent, bold: true },
          { text: ` ${pkg.version}`, color: COLORS.dim, bold: false },
        ]),
        ...wrapped(HINTS.join(" · "), "muted", width),
      ];
    case "user": {
      const background = COLORS.userMessageBg;
      const text = wrapLines(entry.text, width - 1).map((part) =>
        row([{ text: ` ${part}`, color: COLORS.userMessageText, bold: false }], background),
      );
      return [blank(), blank(background), ...text, blank(background)];
    }
    case "output":
      return [blank(), ...entry.lines.flatMap((line) => wrapped(line.text, line.tone, width))];
    default:
      return assertNever(entry);
  }
}

export function transcriptRows(entries: readonly TranscriptEntry[], width: number): readonly Row[] {
  return entries.flatMap((entry) => entryRows(entry, width));
}
