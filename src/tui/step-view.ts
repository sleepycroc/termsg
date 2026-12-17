import { remainingTime, stepLines } from "../config/steps.ts";
import type { LoginStep } from "../core/adapter.ts";
import { TUI_TEXTS } from "./account-texts.ts";
import { graphemes } from "./wrap.ts";

/** What a login shows above the editor: lines that fit the width, and when a QR expires. */
export interface StepView {
  readonly lines: readonly string[];
  readonly expiresAt?: number;
}

/** `line` cut into rows of at most `width` columns (a URL shown when the QR does not fit). */
function rowsOf(line: string, width: number): readonly string[] {
  if (Bun.stringWidth(line) <= width) return [line];
  const rows: string[] = [];
  let row = "";
  for (const char of graphemes(line)) {
    if (Bun.stringWidth(row + char) > width) {
      rows.push(row);
      row = "";
    }
    row += char;
  }
  return [...rows, row];
}

export function stepView(step: LoginStep, width: number): StepView {
  const lines = stepLines(step, width, TUI_TEXTS).flatMap((line) => rowsOf(line, width));
  return step.kind === "qr" && step.expiresAt !== undefined
    ? { lines, expiresAt: step.expiresAt }
    : { lines };
}

/** The rows the live region draws for `step` at `now`: its lines, then the countdown. */
export function stepRows(step: StepView | undefined, now: number): readonly string[] {
  if (step === undefined) return [];
  if (step.expiresAt === undefined) return step.lines;
  return [...step.lines, TUI_TEXTS.remaining(remainingTime(step.expiresAt, now))];
}
