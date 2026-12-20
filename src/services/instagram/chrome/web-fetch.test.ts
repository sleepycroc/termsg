import { expect, test } from "bun:test";
import { dirname, join } from "node:path";

const GLOBAL_FETCH = /globalThis\.fetch|(?<![\w.])fetch\(/;
/**
 * Static imports and re-exports (type-only included), bare side-effect imports and dynamic
 * `import()` with a literal path.
 */
const LOCAL_IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)"(\.{1,2}\/[^"]+\.ts)"/g;
/** A dynamic `import()` whose argument is not a string literal: its module cannot be checked. */
const OPAQUE_IMPORT = /import\s*\(\s*(?!")/;

/**
 * Every local module the entries reach through static imports, re-exports and literal dynamic
 * imports; a non-literal dynamic import is an offender of its own, since nothing it loads is known.
 */
async function reachable(
  entries: readonly string[],
): Promise<{ files: string[]; opaque: string[] }> {
  const seen = new Set<string>();
  const opaque: string[] = [];
  const queue = [...entries];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await Bun.file(file).text();
    if (OPAQUE_IMPORT.test(source)) opaque.push(file);
    for (const [, path] of source.matchAll(LOCAL_IMPORT)) {
      if (path !== undefined) queue.push(join(dirname(file), path));
    }
  }
  return { files: [...seen], opaque };
}

const ENTRIES = ["web-fetch.ts", "helper-main.ts"].map((file) => join(import.meta.dir, file));

test("the web Fetch module, the helper process and all they import never reference the global fetch", async () => {
  const { files, opaque } = await reachable(ENTRIES);
  const offenders = [];
  for (const file of files) {
    if (GLOBAL_FETCH.test(await Bun.file(file).text())) offenders.push(file);
  }

  expect(files).toEqual(expect.arrayContaining([...ENTRIES, join(import.meta.dir, "engine.ts")]));
  expect(opaque).toEqual([]);
  expect(offenders).toEqual([]);
});
