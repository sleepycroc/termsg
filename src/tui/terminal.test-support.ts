import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { AdapterMap } from "../core/effects.ts";
import { startTui } from "./start.tsx";

const WAIT_MS = 2_000;

export const KEYS = {
  enter: "\r",
  backspace: "\u007f",
  left: "\u001b[D",
  right: "\u001b[C",
  home: "\u001b[H",
  end: "\u001b[F",
  ctrlC: "\u0003",
} as const;

/**
 * Runs `startTui` on a fake TTY. Ink runs in debug mode, so every frame written is the whole
 * screen: all static lines followed by the dynamic area.
 */
export function runTui(adapters: AdapterMap) {
  const frames = new EventEmitter();
  let frame = "";
  const stdout = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        frame = Bun.stripANSI(String(chunk));
        frames.emit("frame");
        done();
      },
    }),
    { columns: 100, rows: 40, isTTY: true },
  );
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  });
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

  const inputLine = () => frame.trimEnd().split("\n").at(-1) ?? "";

  return {
    exited,
    waitFor,
    inputLine,
    press: (keys: string) => stdin.write(keys),
    submit: (text: string) => stdin.write(text + KEYS.enter),
    frame: () => frame,
  };
}
