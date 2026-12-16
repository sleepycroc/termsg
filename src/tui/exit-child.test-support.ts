/**
 * Runs the demo TUI on the real process streams for the exit tests, which run it in a PTY.
 * `reject` leaves an unhandled rejection right after start; `hang` gives an adapter whose
 * close never settles and holds a timer, like a stuck socket. After the TUI settles it prints
 * whether stdin is still in raw mode and exits with the status the TUI reported, as main does.
 */
import type { Adapter } from "../core/adapter.ts";
import type { ServiceId } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { startTui } from "./start.tsx";

const mode = Bun.argv[2];

function stuckOnClose(adapter: Adapter): Adapter {
  return {
    ...adapter,
    close: () =>
      new Promise<void>(() => {
        setInterval(() => {}, 1_000);
      }),
  };
}

const demo = createDemoAdapters();
const adapters =
  mode === "hang"
    ? new Map([...demo].map(([id, adapter]): [ServiceId, Adapter] => [id, stuckOnClose(adapter)]))
    : demo;

const report = (outcome: string) =>
  process.stdout.write(`\n${outcome} raw=${String(process.stdin.isRaw)}\n`);

const done = startTui(adapters);
if (mode === "reject") void Promise.reject(new Error("late close"));
await done.then(
  (code) => {
    report("RESTORED");
    process.exit(code);
  },
  (error: unknown) => report(`FAILED ${String(error)}`),
);
