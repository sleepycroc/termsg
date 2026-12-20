import { AdapterError } from "../../../core/errors.ts";
import { CHROME_TARGETS } from "./pins.ts";
import { profileError, WINDOWS_TEXT } from "./texts.ts";

interface TargetRow {
  readonly name: string;
  readonly major: number;
  readonly macos: boolean;
}

/** How far a browser may be ahead of the newest target before its hello is too old to pass. */
export const MAX_LEAD = 8;

export const uaMajor = (userAgent: string): number | undefined => {
  const major = /Chrome\/(\d+)/.exec(userAgent)?.[1];
  return major === undefined ? undefined : Number(major);
};

/**
 * The curl-impersonate target for a browser's UA (#88 D2): the newest target at or below its
 * Chrome major, the `_macos` variant for a macOS UA when that major has one. The UA itself is
 * never rewritten. A Windows UA, a major below every target or more than 8 above the chosen one
 * is refused.
 */
export function chromeTarget(
  userAgent: string,
  targets: readonly TargetRow[] = CHROME_TARGETS,
): string {
  if (/Windows/.test(userAgent)) throw new AdapterError("unavailable", WINDOWS_TEXT);
  const major = uaMajor(userAgent);
  if (major === undefined) throw profileError("?");
  const eligible = targets.filter((row) => row.major <= major);
  const newest = Math.max(...eligible.map((row) => row.major));
  if (eligible.length === 0 || major - newest > MAX_LEAD) throw profileError(String(major));
  const atNewest = eligible.filter((row) => row.major === newest);
  const mac = /Macintosh|Mac OS X/.test(userAgent);
  const chosen =
    (mac ? atNewest.find((row) => row.macos) : undefined) ??
    atNewest.find((row) => !row.macos) ??
    atNewest[0];
  if (chosen === undefined) throw profileError(String(major));
  return chosen.name;
}
