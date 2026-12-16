import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { Adapter } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import { SERVICE_IDS, type AdapterEvent, type ServiceId } from "../core/types.ts";
import { createDemoAdapter } from "../services/demo/adapter.ts";
import type { SeedChat } from "../services/demo/data.ts";
import type { TerminalSize } from "./layout.ts";
import { startTui } from "./start.tsx";

const WAIT_MS = 2_000;

export const KEYS = {
  enter: "\r",
  backspace: "\u007f",
  left: "\u001b[D",
  right: "\u001b[C",
  up: "\u001b[A",
  down: "\u001b[B",
  home: "\u001b[H",
  end: "\u001b[F",
  pageUp: "\u001b[5~",
  pageDown: "\u001b[6~",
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

/** Splits a full-height frame into the header, body, status line and input box rows. */
export function regions(frame: string) {
  const lines = frame.split("\n");
  const boxTop = lines.findLastIndex((line) => line.startsWith("╭"));
  return {
    lines,
    header: lines[0] ?? "",
    body: lines.slice(1, boxTop - 1).map((line) => line.trimEnd()),
    status: (lines[boxTop - 1] ?? "").trimEnd(),
    input: lines.slice(boxTop + 1, -1).map((line) => line.slice(2, -2).trimEnd()),
    last: lines.at(-1) ?? "",
  };
}

/**
 * Runs `startTui` on a fake TTY of `size`. Ink runs in debug mode, so every frame written is
 * the whole screen.
 */
export function runTui(adapters: AdapterMap, size: TerminalSize = { columns: 100, rows: 40 }) {
  const frames = new EventEmitter();
  let frame = "";
  const stdout = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        const text = Bun.stripANSI(String(chunk));
        if (text !== "") {
          frame = text;
          frames.emit("frame");
        }
        done();
      },
    }),
    { columns: size.columns, rows: size.rows, isTTY: true },
  );
  const { stdin } = fakeStdin();
  const exited = startTui(adapters, { stdin, stdout, debug: true, interactive: true });

  const waitFor = (predicate: (frame: string) => boolean, what: string) =>
    new Promise<string>((resolve, reject) => {
      const check = () => {
        if (!predicate(frame)) return;
        cleanup();
        resolve(frame);
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`timed out waiting for ${what}; last frame:\n${frame}`));
      }, WAIT_MS);
      const cleanup = () => {
        clearTimeout(timer);
        frames.off("frame", check);
      };
      frames.on("frame", check);
      check();
    });

  return {
    exited,
    waitFor,
    screen: () => regions(frame),
    inputLine: () => regions(frame).input.join(""),
    press: (keys: string) => stdin.write(keys),
    submit: (text: string) => stdin.write(text + KEYS.enter),
    resize(columns: number, rows: number) {
      Object.assign(stdout, { columns, rows });
      stdout.emit("resize");
    },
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
