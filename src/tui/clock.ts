/** Time for the countdowns the TUI draws; tests pass one they advance by hand. */
export interface Clock {
  now(): number;
  /** Calls `listener` every `ms` until the returned call. */
  every(ms: number, listener: () => void): () => void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  every(ms, listener) {
    const timer = setInterval(listener, ms);
    return () => clearInterval(timer);
  },
};
