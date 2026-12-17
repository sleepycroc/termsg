import { qrRows } from "../auth/qr.ts";
import type { LoginStep } from "../core/adapter.ts";
import type { AccountTexts } from "./accounts-env.ts";

/**
 * The lines a step draws at `width` columns: a QR's caption and rows, or, when the rows do not
 * fit, the caption, `qrTooNarrow` and the data as text. Rows are never wrapped.
 */
export function stepLines(step: LoginStep, width: number, texts: AccountTexts): readonly string[] {
  if (step.kind === "text") return [step.text];
  const rows = qrRows(step.data);
  const fits = rows.every((row) => Bun.stringWidth(row) <= width);
  return fits ? [step.caption, ...rows] : [step.caption, texts.qrTooNarrow, step.data];
}

/** `m:ss` left until `expiresAt`, rounded up to the second and never below `0:00`. */
export function remainingTime(expiresAt: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The transcript line a step leaves once its login ended. */
export const stepSummary = (step: LoginStep): string =>
  step.kind === "text" ? step.text : step.caption;

/**
 * The command line's `show`: prints each QR once with its countdown, again only when the login
 * shows a new code, and each text step as a line. Nothing is redrawn in place.
 */
export function cliSteps(
  texts: AccountTexts,
  out: (text: string) => void,
  columns: () => number,
  now: () => number = Date.now,
): (step: LoginStep | undefined) => void {
  let printed: string | undefined;
  return (step) => {
    if (step === undefined || step.kind === "text") {
      printed = undefined;
      if (step !== undefined) out(step.text);
      return;
    }
    if (step.data === printed) return;
    printed = step.data;
    const lines = stepLines(step, columns(), texts);
    const left =
      step.expiresAt === undefined ? [] : [texts.remaining(remainingTime(step.expiresAt, now()))];
    out([...lines, ...left].join("\n"));
  };
}
