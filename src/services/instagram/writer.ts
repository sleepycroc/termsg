import type { Credentials } from "../../core/adapter.ts";

/**
 * Persists credential updates one save at a time. Updates that arrive while a save runs are merged
 * (the newest value of each key wins) and saved next, so the last write always holds the latest
 * state and an older value never lands after a newer one.
 */
export function credentialWriter(
  save: (update: Credentials) => Promise<void>,
  report?: (error: Error) => void,
): (update: Credentials) => void {
  let pending: Record<string, string> | undefined;
  let running = false;
  const drain = async (): Promise<void> => {
    while (pending !== undefined) {
      const next = pending;
      pending = undefined;
      await save(next).catch((error: unknown) => {
        report?.(error instanceof Error ? error : new Error(String(error)));
      });
    }
    running = false;
  };
  return (update) => {
    pending = { ...pending, ...update };
    if (running) return;
    running = true;
    void drain();
  };
}
