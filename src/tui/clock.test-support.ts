import type { Clock } from "./clock.ts";

/** A clock that moves only when the test calls `advance`, firing every listener once. */
export function manualClock(start: number) {
  let now = start;
  const listeners = new Set<() => void>();
  const clock: Clock = {
    now: () => now,
    every(_ms, listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      for (const listener of listeners) listener();
    },
    ticking: () => listeners.size,
  };
}
