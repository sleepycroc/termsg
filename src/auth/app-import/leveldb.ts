import { join } from "node:path";
import type { ImportSystem } from "./system.ts";

/**
 * Every `.log` and `.ldb` file in a LevelDB directory, as one latin1 string. `.log` (the current
 * write-ahead log) comes first because it holds the freshest, uncompacted records. latin1 keeps a
 * byte-for-byte view so a token embedded in the raw bytes still matches.
 */
export function readLevelDbText(sys: ImportSystem, dir: string): string {
  const names = sys.listDir(dir);
  const logs = names.filter((name) => name.endsWith(".log"));
  const tables = names.filter((name) => name.endsWith(".ldb"));
  const parts: string[] = [];
  for (const name of [...logs, ...tables]) {
    try {
      parts.push(Buffer.from(sys.readFile(join(dir, name))).toString("latin1"));
    } catch {
      // A file that vanished between listing and reading is simply skipped.
    }
  }
  return parts.join("\n");
}

/** Distinct matches of `pattern` across a store's LevelDB directories, newest store first. */
export function scanLevelDb(
  sys: ImportSystem,
  dirs: readonly string[],
  pattern: RegExp,
): { readonly text: string; readonly matches: readonly string[] } {
  const text = dirs.map((dir) => readLevelDbText(sys, dir)).join("\n");
  const found = text.match(pattern) ?? [];
  return { text, matches: [...new Set(found)] };
}
