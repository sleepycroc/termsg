/**
 * Runs the demo TUI on the real process streams for the PTY tests. It prints `BEFORE` first and,
 * once the TUI settles, whether stdin is still in raw mode, like a shell around the app; then it
 * exits with the status the TUI reported, as main does. `reject` leaves an unhandled rejection
 * right after start; `hang` gives an adapter whose close never settles and holds a timer, like a
 * stuck socket. The second argument is the TUI mode, `regular` when absent.
 */
import type { Adapter } from "../core/adapter.ts";
import { DEFAULT_TUI_MODE, parseTuiMode } from "../config/tui-mode.ts";
import type { ServiceId } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { startTui } from "./start.tsx";
import { demoServices } from "./session.ts";

const mode = Bun.argv[2];
const tuiMode = parseTuiMode(Bun.argv[3]) ?? DEFAULT_TUI_MODE;

function stuckOnClose(adapter: Adapter): Adapter {
  return {
    ...adapter,
    close: () =>
      new Promise<void>(() => {
        setInterval(() => {}, 1_000);
      }),
  };
}

const demo = createDemoAdapters(() => new Date("2026-12-15T21:30:00Z"));
const adapters =
  mode === "hang"
    ? new Map([...demo].map(([id, adapter]): [ServiceId, Adapter] => [id, stuckOnClose(adapter)]))
    : demo;

const report = (outcome: string) =>
  process.stdout.write(`${outcome} raw=${String(process.stdin.isRaw)}\n`);

process.stdout.write("BEFORE\n");
const done = startTui(demoServices(adapters), {}, { mode: tuiMode });
if (mode === "reject") void Promise.reject(new Error("late close"));
await done.then(
  (code) => {
    report("RESTORED");
    process.exit(code);
  },
  (error: unknown) => report(`FAILED ${String(error)}`),
);
