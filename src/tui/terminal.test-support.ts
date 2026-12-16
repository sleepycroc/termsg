export { FORCED_COLOR_LEVEL } from "./truecolor.test-support.ts";
import { PassThrough, Writable } from "node:stream";
import type { Adapter } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import { SERVICE_IDS, type AdapterEvent, type ServiceId } from "../core/types.ts";
import { createDemoAdapter } from "../services/demo/adapter.ts";
import type { SeedChat } from "../services/demo/data.ts";
import type { TerminalSize } from "./layout.ts";
import { startTui, type TuiOptions, type TuiStreams } from "./start.tsx";
import { xtermMirror, type XtermMirror } from "./xterm-mirror.test-support.ts";

export const KEYS = {
  enter: "\r",
  backspace: "\u007f",
  left: "\u001b[D",
  right: "\u001b[C",
  up: "\u001b[A",
  down: "\u001b[B",
  home: "\u001b[H",
  end: "\u001b[F",
  ctrlC: "\u0003",
} as const;

/** A fake TTY stdin that Ink can put into raw mode; records every `setRawMode` call. */
export function fakeStdin() {
  const rawModes: boolean[] = [];
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: (mode: boolean) => {
      rawModes.push(mode);
      return stdin;
    },
    ref: () => stdin,
    unref: () => stdin,
  });
  return { stdin, rawModes };
}

/**
 * A fake interactive terminal of `size` whose output is mirrored into xterm.js. Ink runs its
 * real interactive renderer (`debug: false`), so frames are erased and redrawn as for users.
 */
export function fakeTerminal(size: TerminalSize) {
  const screen = xtermMirror(size.columns, size.rows);
  const stdout = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        screen.write(String(chunk));
        done();
      },
    }),
    { columns: size.columns, rows: size.rows, isTTY: true },
  );
  const stderr = new Writable({ write: (_chunk, _encoding, done) => done() });
  const { stdin, rawModes } = fakeStdin();
  const streams: TuiStreams = { stdin, stdout, stderr, debug: false, interactive: true };
  return {
    streams,
    screen,
    rawModes,
    press: (keys: string) => stdin.write(keys),
    resize(columns: number, rows: number) {
      screen.resize(columns, rows);
      Object.assign(stdout, { columns, rows });
      stdout.emit("resize");
    },
  };
}

export function liveRegion(screen: XtermMirror) {
  const content = screen.content();
  const bottom = content.length - 3;
  const top = content.findLastIndex((line, index) => index < bottom && line.startsWith("─"));
  return {
    top: content[top] ?? "",
    input: content.slice(top + 1, bottom),
    bottom: content[bottom] ?? "",
    footer: content.slice(bottom + 1),
    transcript: content.slice(0, Math.max(top - 1, 0)),
  };
}

export function runTui(
  adapters: AdapterMap,
  size: TerminalSize = { columns: 100, rows: 40 },
  options: TuiOptions = { demo: false, mode: "regular" },
) {
  const terminal = fakeTerminal(size);
  const exited = startTui(adapters, terminal.streams, options);
  return {
    ...terminal,
    exited,
    waitFor: (predicate: (text: string) => boolean, what: string) =>
      terminal.screen.waitFor(predicate, what),
    live: () => liveRegion(terminal.screen),
    inputLine: () =>
      liveRegion(terminal.screen)
        .input.map((line) => line.trimEnd())
        .join(""),
    submit: (text: string) => terminal.press(text + KEYS.enter),
  };
}

/** Demo adapters holding `seed`, plus a way to deliver an incoming event to them. */
export function seededAdapters(seed: Partial<Record<ServiceId, readonly SeedChat[]>>) {
  const listeners: ((event: AdapterEvent) => void)[] = [];
  const now = () => new Date("2026-12-15T21:30:00Z");
  const adapters = new Map(
    SERVICE_IDS.flatMap((service): [ServiceId, Adapter][] => {
      const chats = seed[service];
      if (chats === undefined) return [];
      const base = createDemoAdapter(service, chats, now);
      const adapter: Adapter = {
        ...base,
        subscribe(listener) {
          listeners.push(listener);
          return base.subscribe(listener);
        },
      };
      return [[service, adapter]];
    }),
  );
  return {
    adapters,
    emit: (event: AdapterEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}
