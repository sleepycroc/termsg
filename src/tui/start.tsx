import { render, type RenderOptions } from "ink";
import type { AdapterMap } from "../core/effects.ts";
import { App } from "./App.tsx";
import { createSession } from "./session.ts";

export type TuiStreams = Pick<
  RenderOptions,
  "stdin" | "stdout" | "stderr" | "debug" | "interactive"
>;

/** Runs the terminal UI on `adapters` until the user quits, then closes every adapter. */
export async function startTui(adapters: AdapterMap, streams: TuiStreams = {}): Promise<void> {
  const session = createSession(adapters);
  const app = render(<App session={session} />, { ...streams, exitOnCtrlC: false });
  try {
    await app.waitUntilExit();
  } finally {
    await session.close();
  }
}
