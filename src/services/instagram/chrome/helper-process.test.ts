import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FROM_HELPER, frameReader } from "./ipc.ts";
import { spawnHelper } from "./net.ts";

let dir = "";
afterEach(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
  dir = "";
});

test("the helper's stderr is appended to the log file, and its stdout carries frames only", async () => {
  dir = await mkdtemp(join(tmpdir(), "termsg-helper-"));
  const log = join(dir, "termsg.log");
  await Bun.write(log, "an earlier line\n");
  const helper = spawnHelper(join(dir, "missing-libcurl-impersonate.so"), log);
  const out: Uint8Array[] = [];
  for await (const chunk of helper.output) out.push(chunk);

  expect(await helper.exited).toBe(1);
  const frames = frameReader()(Buffer.concat(out));
  expect(frames.map((frame) => [frame.type, frame.id])).toEqual([[FROM_HELPER.err, 0]]);
  const written = await Bun.file(log).text();
  expect(written.startsWith("an earlier line\n")).toBe(true);
  expect(written).toContain("chrome helper could not start:");
});
