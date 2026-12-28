import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";

/**
 * The read-only OS access an import needs. Every real call reads; nothing here writes, so an
 * import never changes the desktop app's files or a browser profile. Tests pass a fake.
 */
export interface ImportSystem {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** Whether a file or directory exists. */
  exists(path: string): boolean;
  /** The entry names in a directory, or `[]` when it is missing or unreadable. */
  listDir(path: string): readonly string[];
  /** A file's bytes; throws when it is missing. */
  readFile(path: string): Uint8Array;
  /**
   * The macOS "Safe Storage" password for a keychain service (e.g. "Slack Safe Storage"). Throws
   * when the keychain prompt is denied or the item is absent; the caller treats that as denial.
   */
  keychainPassword(service: string): string;
}

/** The real system: reads the filesystem and the login keychain, and never writes. */
export function systemImport(): ImportSystem {
  return {
    platform: process.platform,
    home: homedir(),
    exists: (path) => existsSync(path),
    listDir: (path) => {
      try {
        return readdirSync(path);
      } catch {
        return [];
      }
    },
    readFile: (path) => readFileSync(path),
    keychainPassword: (service) =>
      execFileSync("security", ["find-generic-password", "-s", service, "-w"], {
        encoding: "utf8",
      }).trim(),
  };
}
