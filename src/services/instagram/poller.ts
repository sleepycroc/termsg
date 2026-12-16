import { AdapterError } from "../../core/errors.ts";
import { assertNever } from "../../core/types.ts";

/** Resolves after `ms`, or as soon as `signal` aborts. */
export type Wait = (ms: number, signal: AbortSignal) => Promise<void>;

export const realWait: Wait = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export interface PollSchedule {
  readonly intervalMs: number;
  /** Up to this much is added at random to every delay. */
  readonly jitterMs: number;
}

export interface PollTiming {
  readonly wait: Wait;
  /** A number in [0, 1). */
  readonly random: () => number;
}

export interface PollJob {
  readonly schedule: PollSchedule;
  tick(): Promise<void>;
  report(error: Error): void;
}

const MAX_BACKOFF_MS = 15 * 60_000;

export function pollDelay(schedule: PollSchedule, failures: number, random: number): number {
  const backoff = Math.min(schedule.intervalMs * 2 ** failures, MAX_BACKOFF_MS);
  return backoff + Math.floor(random * schedule.jitterMs);
}

/**
 * Runs `tick` after every delay until `signal` aborts. `rate_limited` doubles the
 * delay until a tick succeeds; `auth` stops the loop, since retrying cannot help.
 */
export async function runPolling(
  job: PollJob,
  timing: PollTiming,
  signal: AbortSignal,
): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    await timing.wait(pollDelay(job.schedule, failures, timing.random()), signal);
    if (signal.aborted) return;
    try {
      await job.tick();
      failures = 0;
    } catch (error) {
      if (!(error instanceof AdapterError)) {
        job.report(error instanceof Error ? error : new Error(String(error)));
        continue;
      }
      job.report(error);
      switch (error.kind) {
        case "auth":
          return;
        case "rate_limited":
          failures += 1;
          break;
        case "permission":
        case "network":
        case "unsupported":
        case "not_sent":
        case "uncertain":
        case "unavailable":
          break;
        default:
          assertNever(error.kind);
      }
    }
  }
}
