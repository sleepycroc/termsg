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
  valueDifferences,
  type RunRecord,
} from "../../src/services/instagram/chrome/proof/record.ts";
import {
  proofCert,
  proofRoute,
  termsgRun,
  type BrowserCapture,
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
const captures: BrowserCapture[] = [];
let product = "";
try {
  for (let run = 1; run <= runs; run += 1) {
    let capture: BrowserCapture | undefined;
    aside.push(
      await once(async (front) => {
        const out = await guarded(() => asideRun(front, tmpdir()));
        product = out.product;
        capture = out.capture;
        // R7: the stored scheme is the media query's reading; the navigation's header must agree.
        if (out.sentColorScheme !== out.capture.hints.colorScheme) {
          throw new Error(
            `run ${run}: prefers-color-scheme read ${out.capture.hints.colorScheme}, sent ${out.sentColorScheme}`,
          );
        }
        return out.zstd;
      }),
    );
    if (capture === undefined) throw new Error(`run ${run}: Aside gave no capture`);
    captures.push(capture);
    const browser = capture;
    termsg.push(
      await once((front) => termsgRun(front, { library, caFile: cert.certFile, log }, browser)),
    );
    console.error(`run ${run}/${runs} recorded`);
  }
} finally {
  await cert.remove();
}
const [browser] = captures;
if (browser === undefined) throw new Error("no run recorded");
if (captures.some((capture) => JSON.stringify(capture) !== JSON.stringify(browser))) {
  throw new Error("Aside's capture varied between runs");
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
const target = chromeTarget(browser.userAgent);
const differences = valueDifferences(asideSummary, termsgSummary);
const asideValues = Object.fromEntries(
  ["document", "graphql", "websocket"].map((kind) => [
    `${kind}.values`,
    asideSummary[`${kind}.values`],
  ]),
);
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
  json({
    record,
    target,
    templates: templatesOf(asideSummary),
    browser,
    aside: asideValues,
    client: termsgSummary,
  }),
);
await writeFile(join(outDir, "termsg-runs.json"), json(termsg));
await writeFile(join(outDir, "comparison.md"), comparison(asideSummary, termsgSummary));
console.error(`wrote aside-${major}.json, expected-client.json and comparison.md to ${outDir}`);
if (differences.length > 0) {
  throw new Error(`termsg's header values differ from Aside's:\n${differences.join("\n")}`);
}
