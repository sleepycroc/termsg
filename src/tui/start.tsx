import { render, type Instance, type RenderOptions } from "ink";
import { constants } from "node:os";
import { ReadStream } from "node:tty";
import { Component, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { TuiMode } from "../config/tui-mode.ts";
import { App } from "./App.tsx";
import type { Clock } from "./clock.ts";
import { RunContext } from "./run-context.ts";
import { createSession, type Session, type SessionServices } from "./session.ts";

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

const columnsOf = (stream: NodeJS.WritableStream): number | undefined =>
  "columns" in stream && typeof stream.columns === "number" ? stream.columns : undefined;

/** How long closing the adapters may take once the screen is gone; a stuck one is left behind. */
const CLOSE_TIMEOUT_MS = 2_000;

const CLOSING_SIGNALS = ["SIGTERM", "SIGHUP"] as const;
type ClosingSignal = (typeof CLOSING_SIGNALS)[number];

const BEGIN_SYNC = "\u001b[?2026h";
const END_SYNC = "\u001b[?2026l";
export const CLEAR_ALL = "\u001b[2J\u001b[H\u001b[3J";

interface RunState {
  readonly epoch: number;
  readonly closing: boolean;
}

function runStore() {
  let state: RunState = { epoch: 0, closing: false };
  const listeners = new Set<() => void>();
  const set = (next: RunState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    redraw: () => set({ ...state, epoch: state.epoch + 1 }),
    close: () => set({ ...state, closing: true }),
  };
}

type RunStore = ReturnType<typeof runStore>;

interface BoundaryProps {
  readonly onError: (error: Error) => void;
  readonly children: ReactNode;
}

class Boundary extends Component<BoundaryProps, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error) {
    this.props.onError(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

interface RootProps extends BoundaryProps {
  readonly store: RunStore;
  readonly mode: TuiMode;
  readonly close: () => void;
}

function Root({ store, mode, close, onError, children }: RootProps) {
  const { epoch, closing } = useSyncExternalStore(store.subscribe, store.get);
  const controls = useMemo(() => ({ mode, epoch, close }), [mode, epoch, close]);
  if (closing) return null;
  return (
    <Boundary onError={onError}>
      <RunContext value={controls}>{children}</RunContext>
    </Boundary>
  );
}

/**
 * Renders `node` in `mode`. In `regular` mode it stays on the main screen: the terminal keeps the
 * scrollback, `<Static>` output stays where it was printed and only the live frame is redrawn; a
 * width change clears the screen and the scrollback once per tick and prints the transcript again
 * at the new width. In `fullscreen` mode Ink draws whole frames in the alternate screen, and
 * leaving it brings back the screen as it was before.
 *
 * Every exit (`close`, a closing signal, a render error, an uncaught exception or an unhandled
 * rejection) first renders an empty frame and waits for it to reach the terminal, then unmounts,
 * so the scrollback ends with the transcript (or the alternate screen is left) and the keyboard
 * protocol is popped before the shell gets the terminal back; an error then
 * rejects the promise. Resolves to the process exit status: 0, or 128 + the signal number after
 * a closing signal.
 */
export async function runTerminal(
  node: ReactNode,
  mode: TuiMode,
  streams: TuiStreams = {},
): Promise<number> {
  const stdout = streams.stdout ?? process.stdout;
  const store = runStore();
  let failure: Error | undefined;
  let signalled: ClosingSignal | undefined;
  let closing: Promise<void> | undefined;
  // An error in the first commit closes from inside `render`, before it has returned.
  const mounted = Promise.withResolvers<Instance>();
  const close = () => {
    closing ??= (async () => {
      const instance = await mounted.promise;
      store.close();
      await instance.waitUntilRenderFlush();
      instance.unmount();
    })();
  };
  const fail = (error: unknown) => {
    failure ??= error instanceof Error ? error : new Error(String(error));
    close();
  };
  const stop = (signal: ClosingSignal) => {
    signalled ??= signal;
    close();
  };
  const interactive = streams.interactive ?? isTerminal(stdout);
  // Ink asks for the kitty protocol before its input hooks turn on raw mode. A terminal answers at
  // once, and a tty still in cooked mode would echo the answer and hold it until Enter, so the
  // protocol would never be enabled. Raw mode from the start lets Ink read the answer.
  const stdin = streams.stdin ?? process.stdin;
  const tty = interactive && stdin instanceof ReadStream ? stdin : undefined;
  tty?.setRawMode(true);
  const app = render(
    <Root store={store} mode={mode} close={close} onError={fail}>
      {node}
    </Root>,
    {
      ...streams,
      interactive,
      exitOnCtrlC: false,
      alternateScreen: mode === "fullscreen",
      incrementalRendering: true,
      // Shift+Enter is only told apart from Enter under the kitty protocol. Ink pushes it once the
      // terminal answers its query and pops it on unmount, which every exit below goes through.
      kittyKeyboard: { mode: "auto", flags: ["disambiguateEscapeCodes"] },
    },
  );
  mounted.resolve(app);

  // Ink's own resize handler runs first and redraws the live frame; this one, registered after
  // it, only marks a width change, and one step per tick does the full redraw.
  let columns = columnsOf(stdout);
  let redrawPending = false;
  const redraw = async () => {
    redrawPending = false;
    if (closing !== undefined) return;
    stdout.write(BEGIN_SYNC);
    app.clear();
    stdout.write(CLEAR_ALL);
    store.redraw();
    await app.waitUntilRenderFlush();
    stdout.write(END_SYNC);
  };
  const resized = () => {
    // Fullscreen frames fill the screen, so Ink's own redraw after a resize repaints all of it.
    if (mode === "fullscreen" || columnsOf(stdout) === columns) return;
    columns = columnsOf(stdout);
    if (redrawPending) return;
    redrawPending = true;
    setImmediate(() => void redraw());
  };

  stdout.on("resize", resized);
  for (const signal of CLOSING_SIGNALS) process.on(signal, stop);
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  try {
    await app.waitUntilExit();
  } finally {
    stdout.off("resize", resized);
    for (const signal of CLOSING_SIGNALS) process.off(signal, stop);
    process.off("uncaughtException", fail);
    process.off("unhandledRejection", fail);
    tty?.setRawMode(false);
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

export interface TuiOptions {
  readonly mode: TuiMode;
  /** The config's `chatPageSize` as written. */
  readonly chatPageSize?: unknown;
  /** What a login's countdown counts with; the system clock when absent. */
  readonly clock?: Clock;
}

/**
 * Runs the terminal UI on `services` until the user quits or a closing signal arrives, then
 * closes every adapter, waiting at most `CLOSE_TIMEOUT_MS`. Resolves to the exit status
 * `runTerminal` reports.
 */
export async function startTui(
  services: SessionServices,
  streams: TuiStreams = {},
  options: TuiOptions = { mode: "regular" },
): Promise<number> {
  const { chatPageSize, clock } = options;
  const session = createSession(services, {
    chatPageSize,
    ...(clock === undefined ? {} : { clock }),
  });
  const demo = services.config === undefined;
  try {
    return await runTerminal(<App session={session} demo={demo} />, options.mode, streams);
  } finally {
    await closeWithin(session, CLOSE_TIMEOUT_MS);
  }
}
