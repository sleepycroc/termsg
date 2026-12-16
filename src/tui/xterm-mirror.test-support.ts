import { EventEmitter } from "node:events";
import { Terminal } from "@xterm/xterm";

/** Each wait fails with its own message well before a test's own timeout. */
const WAIT_MS = 2_000;

export interface Cell {
  readonly chars: string;
  /** `0xRRGGBB` when the cell has a truecolor color. */
  readonly foreground: number | undefined;
  readonly background: number | undefined;
}

/**
 * Headless xterm.js fed with everything a program writes, in order, so tests assert on what a
 * terminal shows (scrollback and viewport) instead of on the raw stream.
 */
export function xtermMirror(columns: number, rows: number) {
  // A TTY turns each "\n" into "\r\n" on output (onlcr); PTY output already carries both.
  const term = new Terminal({
    cols: columns,
    rows,
    scrollback: 10_000,
    allowProposedApi: true,
    convertEol: true,
  });
  const parsed = new EventEmitter();
  let raw = "";
  let queue = Promise.resolve();
  const enqueue = (step: () => void | Promise<void>) => {
    queue = queue.then(step).then(() => {
      parsed.emit("parsed");
    });
  };

  const lines = (): readonly string[] => {
    const buffer = term.buffer.active;
    return Array.from(
      { length: buffer.length },
      (_, row) => buffer.getLine(row)?.translateToString(true) ?? "",
    );
  };
  const text = () => lines().join("\n").trimEnd();

  return {
    write(data: string) {
      raw += data;
      enqueue(() => new Promise<void>((resolve) => term.write(data, resolve)));
    },
    /** Takes effect after everything written so far, as in a real terminal. */
    resize(nextColumns: number, nextRows: number) {
      enqueue(() => term.resize(nextColumns, nextRows));
    },
    raw: () => raw,
    /** Resolves once everything written so far has been parsed. */
    idle: (): Promise<void> => queue,
    lines,
    text,
    content: (): readonly string[] => {
      const all = lines();
      return all.slice(0, all.findLastIndex((line) => line.trim() !== "") + 1);
    },
    cell(row: number, column: number): Cell {
      const cell = term.buffer.active.getLine(row)?.getCell(column);
      return {
        chars: cell?.getChars() ?? "",
        foreground: cell?.isFgRGB() === true ? cell.getFgColor() : undefined,
        background: cell?.isBgRGB() === true ? cell.getBgColor() : undefined,
      };
    },
    cursor: () => {
      const buffer = term.buffer.active;
      return { x: buffer.cursorX, y: buffer.baseY + buffer.cursorY };
    },
    waitFor(predicate: (text: string) => boolean, what: string): Promise<string> {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (!predicate(text())) return;
          cleanup();
          resolve(text());
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`timed out waiting for ${what}; the terminal shows:\n${text()}`));
        }, WAIT_MS);
        const cleanup = () => {
          clearTimeout(timer);
          parsed.off("parsed", check);
        };
        parsed.on("parsed", check);
        check();
      });
    },
    dispose: () => term.dispose(),
  };
}

export type XtermMirror = ReturnType<typeof xtermMirror>;
