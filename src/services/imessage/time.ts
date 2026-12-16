/** Messages stores dates relative to 2001-01-01T00:00:00Z (the Core Data epoch). */
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

/** Values this large cannot be seconds (they would be thousands of years away). */
const NANOSECOND_THRESHOLD = 1e11;

/**
 * Converts a `message.date` value: nanoseconds since 2001 on macOS 10.13+,
 * plain seconds since 2001 in older databases.
 */
export function appleDate(raw: number): Date {
  const offsetMs = Math.abs(raw) >= NANOSECOND_THRESHOLD ? raw / 1e6 : raw * 1000;
  return new Date(APPLE_EPOCH_MS + offsetMs);
}
