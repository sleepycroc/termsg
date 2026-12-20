// Records headless Aside and termsg's web client against the local fingerprint front (#88 D13).
// Usage: bun scripts/fingerprint/record.ts <out dir> [runs=20]
// Needs TERMSG_TEST_CURL_CONFIG (see scripts/install-curl-impersonate.ts). Nothing leaves 127.0.0.1.
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFront, type Front } from "../../src/services/instagram/chrome/proof/front.ts";
import {
  runRecord,
  summarize,
  type RunRecord,
} from "../../src/services/instagram/chrome/proof/record.ts";
import {
  PROOF_UA,
  proofCert,
  proofRoute,
  termsgRun,
} from "../../src/services/instagram/chrome/proof/run.test-support.ts";
import { realLibrary } from "../../src/services/instagram/chrome/real-library.test-support.ts";
import { chromeTarget } from "../../src/services/instagram/chrome/target.ts";
import { comparison, templatesOf } from "./compare.ts";
import { asideRun } from "./aside.ts";
import { ASIDE, guarded } from "./launch.ts";

const [outDir, runsArg] = process.argv.slice(2);
if (outDir === undefined) throw new Error("usage: record.ts <out dir> [runs]");
const runs = Number(runsArg ?? "20");
const library = await realLibrary();
if (library === undefined) throw new Error("set TERMSG_TEST_CURL_CONFIG first");
const cert = await proofCert(tmpdir());
const log = join(cert.dir, "helper.log");

const once = async (client: (front: Front) => Promise<boolean>) => {
  const front = await startFront({ key: cert.key, cert: cert.cert, route: proofRoute });
  try {
    return runRecord(front, await client(front));
  } finally {
    await front.stop();
  }
};

const aside: RunRecord[] = [];
const termsg: RunRecord[] = [];
let product = "";
try {
  for (let run = 1; run <= runs; run += 1) {
    aside.push(
      await once(async (front) => {
        const out = await guarded(() => asideRun(front, tmpdir()));
        product = out.product;
        return out.zstd;
      }),
    );
    termsg.push(await once((front) => termsgRun(front, { library, caFile: cert.certFile, log })));
    console.error(`run ${run}/${runs} recorded`);
  }
} finally {
  await cert.remove();
}

const version = Bun.spawnSync([
  "plutil",
  "-extract",
  "CFBundleShortVersionString",
  "raw",
  ASIDE.replace(/MacOS\/Aside$/, "Info.plist"),
]);
const major = Number(/\/(\d+)\./.exec(product)?.[1] ?? "0");
const date = new Date().toISOString().slice(0, 10);
const record = {
  provisional: false,
  browser: `Aside ${version.stdout.toString().trim()} (headless, ${product})`,
  chromeMajor: major,
  runs,
  date,
};
/** How many runs sent each HEADERS priority, per kind: which dependency is the common case. */
const priorityRuns = (records: readonly RunRecord[]) =>
  Object.fromEntries(
    (["document", "graphql", "resumed"] as const).map((kind) => [
      kind,
      Object.fromEntries(
        Map.groupBy(records, (run) => run[kind].headersPriority)
          .entries()
          .map(([value, group]) => [value, group.length]),
      ),
    ]),
  );
const asideSummary = summarize(aside);
const termsgSummary = summarize(termsg);
const target = chromeTarget(PROOF_UA);
await mkdir(outDir, { recursive: true });
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
await writeFile(
  join(outDir, `aside-${major}.json`),
  json({
    ...record,
    summary: asideSummary,
    headersPriorityRuns: priorityRuns(aside),
    extensionOrders: aside.map((run) => run.document.extensionOrder),
  }),
);
await writeFile(
  join(outDir, "expected-client.json"),
  json({ record, target, templates: templatesOf(asideSummary), client: termsgSummary }),
);
await writeFile(join(outDir, "termsg-runs.json"), json(termsg));
await writeFile(join(outDir, "comparison.md"), comparison(asideSummary, termsgSummary));
console.error(`wrote aside-${major}.json, expected-client.json and comparison.md to ${outDir}`);
