import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { MSG_OFFSETS } from "./curl.ts";
import { sha256 } from "./install.ts";
import { localH2, realLibrary, type LocalH2 } from "./local-h2.test-support.ts";

const library = await realLibrary();
/** Larger than curl's 16 KiB write buffer, so the body comes in many callbacks over one buffer. */
const BODY = Buffer.from(Array.from({ length: 200_000 }, (_, i) => i % 251));

interface Probe {
  readonly result: number;
  readonly httpVersion: number;
  readonly chunks: number;
  readonly sha256: string;
  readonly ids: readonly number[];
  readonly errors: readonly string[];
  readonly offsets: readonly number[];
}

async function probe(server: LocalH2, mode: "ok" | "throw"): Promise<Probe> {
  const proc = Bun.spawn(
    [process.execPath, join(import.meta.dir, "curl-probe.test-support.ts"), library ?? ""].concat([
      `${server.origin}/body`,
      server.caFile,
      mode,
    ]),
    { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`the probe exited with ${code}: ${err}`);
  return JSON.parse(out);
}

describe.skipIf(library === undefined)("the libcurl binding, in a process of its own", () => {
  let server: LocalH2;

  beforeAll(async () => {
    server = await localH2((_request, response) => response.end(BODY));
  });
  afterAll(async () => {
    await server.stop();
  });

  test("an option set through the shim reads back, and every chunk is a copy", async () => {
    const done = await probe(server, "ok");

    expect({ result: done.result, httpVersion: done.httpVersion }).toEqual({
      result: 0,
      httpVersion: 3,
    });
    expect(done.chunks).toBeGreaterThan(1);
    expect(done.sha256).toBe(sha256(BODY));
    expect(done.ids).toEqual([7]);
  });

  test("a callback that throws ends its transfer with CURLE_WRITE_ERROR, and is reported", async () => {
    const done = await probe(server, "throw");

    expect(done.result).toBe(23);
    expect(done.errors[0]).toContain("handler broke");
  });

  test("CURLMsg's offsets are the ones the C compiler lays out", async () => {
    const done = await probe(server, "ok");

    expect(done.offsets).toEqual([MSG_OFFSETS.msg, MSG_OFFSETS.easy, MSG_OFFSETS.result]);
  });
});
