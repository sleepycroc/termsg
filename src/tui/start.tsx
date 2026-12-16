import { render, type RenderOptions } from "ink";
import { constants } from "node:os";
import type { ReactNode } from "react";
import type { AdapterMap } from "../core/effects.ts";
import { App } from "./App.tsx";
import { createSession, type Session } from "./session.ts";

export type TuiStreams = Pick<
  RenderOptions,
  "stdin" | "stdout" | "stderr" | "debug" | "interactive"
>;

/**
 * Ink turns interactive rendering off whenever CI variables are set, even on a real terminal,
 * which would leave a user with `CI` in their shell staring at a blank screen. A chat app
 * decides by the terminal alone.
 */
const isTerminal = (stream: NodeJS.WritableStream): boolean =>
  "isTTY" in stream && stream.isTTY === true;

/** How long closing the adapters may take once the screen is gone; a stuck one is left behind. */
const CLOSE_TIMEOUT_MS = 2_000;

const CLOSING_SIGNALS = ["SIGTERM", "SIGHUP"] as const;
type ClosingSignal = (typeof CLOSING_SIGNALS)[number];

/**
 * Renders `node` full screen in the terminal's alternate screen until it exits. A closing
 * signal, an uncaught exception or an unhandled rejection unmounts Ink first, which restores
 * the primary screen, the cursor and cooked mode; the error then rejects the returned promise.
 * Resolves to the process exit status: 0, or 128 + the signal number after a closing signal.
 */
export async function runFullScreen(node: ReactNode, streams: TuiStreams = {}): Promise<number> {
  const app = render(node, {
    ...streams,
    interactive: streams.interactive ?? isTerminal(streams.stdout ?? process.stdout),
    exitOnCtrlC: false,
    alternateScreen: true,
    incrementalRendering: true,
  });
  // `Instance.unmount` drops its argument, so the failure is kept here and rethrown.
  let failure: Error | undefined;
  let signalled: ClosingSignal | undefined;
  const stop = (signal: ClosingSignal) => {
    signalled ??= signal;
    app.unmount();
  };
  const fail = (error: unknown) => {
    failure ??= error instanceof Error ? error : new Error(String(error));
    app.unmount();
  };
  for (const signal of CLOSING_SIGNALS) process.on(signal, stop);
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  try {
    await app.waitUntilExit();
  } finally {
    for (const signal of CLOSING_SIGNALS) process.off(signal, stop);
    process.off("uncaughtException", fail);
    process.off("unhandledRejection", fail);
  }
  if (failure !== undefined) throw failure;
  return signalled === undefined ? 0 : 128 + constants.signals[signalled];
}

async function closeWithin(session: Session, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  try {
    await Promise.race([session.close(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs the terminal UI on `adapters` until the user quits or a closing signal arrives, then
 * closes every adapter, waiting at most `CLOSE_TIMEOUT_MS`. Resolves to the exit status
 * `runFullScreen` reports.
 */
export async function startTui(adapters: AdapterMap, streams: TuiStreams = {}): Promise<number> {
  const session = createSession(adapters);
  try {
    return await runFullScreen(<App session={session} />, streams);
  } finally {
    await closeWithin(session, CLOSE_TIMEOUT_MS);
  }
}
