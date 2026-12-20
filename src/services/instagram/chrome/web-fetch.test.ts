import { expect, test } from "bun:test";
import { dirname, join } from "node:path";

const GLOBAL_FETCH = /globalThis\.fetch|(?<![\w.])fetch\(/;

/** Every local module `entry` reaches through its imports, type-only imports included. */
async function reachable(entry: string): Promise<string[]> {
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await Bun.file(file).text();
    for (const [, path] of source.matchAll(/from\s+"(\.{1,2}\/[^"]+\.ts)"/g)) {
      if (path !== undefined) queue.push(join(dirname(file), path));
    }
  }
  return [...seen];
}

test("the web Fetch module and everything it imports never reference the global fetch", async () => {
  const files = await reachable(join(import.meta.dir, "web-fetch.ts"));
  const offenders = [];
  for (const file of files) {
    if (GLOBAL_FETCH.test(await Bun.file(file).text())) offenders.push(file);
  }

  expect(files.length).toBeGreaterThan(4);
  expect(offenders).toEqual([]);
});
