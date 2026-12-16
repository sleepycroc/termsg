/**
 * Runs the demo TUI on the real process streams for the exit tests, which run it in a PTY.
 * `reject` leaves an unhandled rejection right after start. After the TUI settles it prints
 * whether stdin is still in raw mode and exits with the status the TUI reported, as main does.
 */
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { startTui } from "./start.tsx";

const report = (outcome: string) =>
  process.stdout.write(`\n${outcome} raw=${String(process.stdin.isRaw)}\n`);

const done = startTui(createDemoAdapters());
if (Bun.argv[2] === "reject") void Promise.reject(new Error("late close"));
await done.then(
  (code) => {
    report("RESTORED");
    process.exitCode = code;
  },
  (error: unknown) => report(`FAILED ${String(error)}`),
);
