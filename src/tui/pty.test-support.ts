import { join } from "node:path";
import type { TuiMode } from "../config/tui-mode.ts";
import type { TerminalSize } from "./layout.ts";
import { FORCED_COLOR_LEVEL } from "./truecolor.test-support.ts";
import { xtermMirror } from "./xterm-mirror.test-support.ts";

const EXIT_WAIT_MS = 5_000;
const KITTY_QUERY = "\u001b[?u";
const KITTY_REPLY = "\u001b[?0u";
/** Each wait fails with its own message well before this per-test timeout. */
export const PTY_TEST_TIMEOUT_MS = 20_000;

export function within<T>(pending: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out waiting for ${what}`)),
      EXIT_WAIT_MS,
    );
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export type ChildMode = "run" | "reject" | "hang";

/**
 * Runs `exit-child.test-support.ts` in a real PTY whose output is mirrored into xterm.js.
 * `CI` is set on purpose: a terminal is interactive whatever the CI variables say. With `kitty`,
 * the PTY answers the kitty keyboard protocol query at once, as a supporting terminal does.
 */
export function ptyChild(
  mode: ChildMode,
  size: TerminalSize,
  tuiMode: TuiMode = "regular",
  kitty = false,
) {
  const screen = xtermMirror(size.columns, size.rows);
  const decoder = new TextDecoder();
  const child = join(import.meta.dir, "exit-child.test-support.ts");
  const proc = Bun.spawn(["bun", child, mode, tuiMode], {
    env: { ...process.env, TERM: "xterm-256color", CI: "true", FORCE_COLOR: FORCED_COLOR_LEVEL },
    terminal: {
      cols: size.columns,
      rows: size.rows,
      data: (pty, data) => {
        const text = decoder.decode(data, { stream: true });
        screen.write(text);
        if (kitty && text.includes(KITTY_QUERY)) pty.write(KITTY_REPLY);
      },
    },
  });
  const { terminal } = proc;
  if (terminal === undefined) throw new Error("the PTY was not created");
  return {
    proc,
    screen,
    type: (text: string) => terminal.write(text),
    resize(columns: number, rows: number) {
      screen.resize(columns, rows);
      terminal.resize(columns, rows);
    },
    /** Waits for the exit status and for xterm.js to parse the last output, then closes the PTY. */
    async exited(): Promise<number> {
      try {
        const code = await within(proc.exited, "the process to exit");
        await screen.idle();
        return code;
      } finally {
        terminal.close();
      }
    },
    kill: () => proc.kill("SIGKILL"),
  };
}
