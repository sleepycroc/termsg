export { FORCED_COLOR_LEVEL } from "./truecolor.test-support.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import type { TuiMode } from "../config/tui-mode.ts";
import { memoryStore } from "../config/store.ts";
import type { Adapter } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import type { Clock } from "./clock.ts";
import { SERVICE_IDS, type AdapterEvent, type ServiceId } from "../core/types.ts";
import { createDemoAdapter } from "../services/demo/adapter.ts";
import type { SeedChat } from "../services/demo/data.ts";
import type { TerminalSize } from "./layout.ts";
import { demoServices, type SessionServices } from "./session.ts";
import { startTui, type TuiStreams } from "./start.tsx";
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
  tab: "\t",
  escape: "\u001b",
  shiftEnter: "\u001b[13;2u",
} as const;

/**
 * Ink's full clear of the primary screen: cursor home, then erase down. It is
 * `homeAndEraseDown` in node_modules/ink/build/ink.js, which the package does not export.
 */
export const INK_FULL_CLEAR = "\u001b[1;1H\u001b[J";

/** What Ink writes to ask for kitty keyboard protocol support, and what a kitty-capable terminal answers. */
export const KITTY_QUERY = "\u001b[?u";
const KITTY_REPLY = "\u001b[?1u";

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
 * With `kitty`, it answers the kitty keyboard protocol query like a terminal that supports it.
 */
export function fakeTerminal(size: TerminalSize, kitty = false) {
  const screen = xtermMirror(size.columns, size.rows);
  const { stdin, rawModes } = fakeStdin();
  const stdout = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        const text = String(chunk);
        screen.write(text);
        if (kitty && text.includes(KITTY_QUERY)) stdin.write(KITTY_REPLY);
        done();
      },
    }),
    { columns: size.columns, rows: size.rows, isTTY: true },
  );
  const stderr = new Writable({ write: (_chunk, _encoding, done) => done() });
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

/** The live region on screen: two borders around the editor, the suggestion list, two footer lines. */
export function liveRegion(screen: XtermMirror) {
  const content = screen.content();
  const footer = content.length - 2;
  const border = (below: number) =>
    content.findLastIndex((line, index) => index < below && line.startsWith("─"));
  const bottom = border(footer);
  const top = border(bottom);
  return {
    top: content[top] ?? "",
    input: content.slice(top + 1, bottom),
    bottom: content[bottom] ?? "",
    list: content.slice(bottom + 1, footer),
    footer: content.slice(footer),
    transcript: content.slice(0, Math.max(top - 1, 0)),
  };
}

export interface RunOptions {
  readonly demo: boolean;
  readonly mode: TuiMode;
  readonly chatPageSize?: unknown;
  readonly clock?: Clock;
}

/**
 * `adapters` as the session's services: demo ones, or connected ones without any service
 * definition, so `/연결` lists nothing and never writes the temporary config dir.
 */
export function servicesOf(adapters: AdapterMap, demo: boolean): SessionServices {
  if (demo) return demoServices(adapters);
  const configDir = join(tmpdir(), `termsg-unused-${crypto.randomUUID()}`);
  return {
    loaded: { adapters, accounts: new Map(), failures: new Map() },
    config: { services: [], store: memoryStore(), configDir, log: () => {} },
  };
}

export function runTui(
  setup: AdapterMap | SessionServices,
  size: TerminalSize = { columns: 100, rows: 40 },
  options: RunOptions = { demo: false, mode: "regular" },
  kitty = false,
) {
  const terminal = fakeTerminal(size, kitty);
  const services = "loaded" in setup ? setup : servicesOf(setup, options.demo);
  const { mode, chatPageSize, clock } = options;
  const exited = startTui(services, terminal.streams, {
    mode,
    chatPageSize,
    ...(clock === undefined ? {} : { clock }),
  });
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
