import type { HelperClock, HelperProcess } from "./client.ts";
import { encodeFrame, frameReader, type Frame, type FrameType } from "./ipc.ts";

/** A helper process in memory: the frames termsg wrote, and a way to answer as the helper would. */
export interface FakeHelper extends HelperProcess {
  readonly received: Frame[];
  readonly signals: string[];
  /** Resolves once a frame of `type` has arrived (now or later). */
  frame(type: number): Promise<Frame>;
  reply(type: FrameType, id: number, payload?: Uint8Array): void;
  exit(code: number): void;
}

export function fakeHelper(pid: number): FakeHelper {
  const read = frameReader();
  const received: Frame[] = [];
  const watchers: { type: number; resolve(frame: Frame): void }[] = [];
  const signals: string[] = [];
  const queue: Uint8Array[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  const exited = Promise.withResolvers<number>();
  const output: AsyncIterable<Uint8Array> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) yield next;
        else if (ended) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
  const exit = (code: number) => {
    ended = true;
    wake?.();
    exited.resolve(code);
  };
  return {
    pid,
    received,
    signals,
    output,
    exited: exited.promise,
    write(bytes) {
      for (const frame of read(bytes)) {
        received.push(frame);
        for (const watcher of watchers.filter((w) => w.type === frame.type)) {
          watchers.splice(watchers.indexOf(watcher), 1);
          watcher.resolve(frame);
        }
      }
    },
    end() {
      signals.push("EOF");
    },
    kill(signal) {
      signals.push(signal);
      exit(137);
    },
    frame(type) {
      const seen = received.find((frame) => frame.type === type);
      if (seen !== undefined) return Promise.resolve(seen);
      return new Promise((resolve) => watchers.push({ type, resolve }));
    },
    reply(type, id, payload) {
      queue.push(encodeFrame(type, id, payload));
      wake?.();
    },
    exit,
  };
}

/** A clock driven by the test: `tick()` runs the interval, `release()` ends the oldest wait. */
export function manualClock() {
  const ticks: (() => void)[] = [];
  const waits: { ms: number; resolve(): void }[] = [];
  const asked: number[] = [];
  let onWait: ((ms: number) => void) | undefined;
  const clock: HelperClock = {
    every(_ms, tick) {
      ticks.push(tick);
      return () => ticks.splice(ticks.indexOf(tick), 1);
    },
    wait(ms) {
      asked.push(ms);
      onWait?.(ms);
      return new Promise((resolve) => waits.push({ ms, resolve }));
    },
  };
  return {
    clock,
    asked,
    /** Resolves with the next wait's length once something waits. */
    waited: () => new Promise<number>((resolve) => (onWait = resolve)),
    tick: () => ticks.forEach((tick) => tick()),
    release() {
      waits.shift()?.resolve();
    },
  };
}
