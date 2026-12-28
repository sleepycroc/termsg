import { describe, expect, test } from "bun:test";
import { readLevelDbText, scanLevelDb } from "./leveldb.ts";
import { fakeSystem } from "./fake-system.test-support.ts";

const DIR = "/db";

describe("readLevelDbText", () => {
  test("reads .log before .ldb and skips other files", () => {
    const sys = fakeSystem({
      dirs: { [DIR]: ["MANIFEST-000001", "000003.ldb", "000004.log", "LOCK"] },
      files: { [DIR + "/000003.ldb"]: "from-ldb", [DIR + "/000004.log"]: "from-log" },
    });
    expect(readLevelDbText(sys, DIR)).toBe("from-log\nfrom-ldb");
  });
});

describe("scanLevelDb", () => {
  test("returns distinct matches across directories", () => {
    const sys = fakeSystem({
      dirs: { "/a": ["1.log"], "/b": ["1.log"] },
      files: {
        "/a/1.log": "noise xoxc-1-2-3-aa noise xoxc-1-2-3-aa",
        "/b/1.log": "xoxc-9-8-7-bb tail",
      },
    });
    const { matches } = scanLevelDb(sys, ["/a", "/b"], /xoxc-[0-9]+-[0-9]+-[0-9]+-[a-z]+/g);
    expect(matches).toEqual(["xoxc-1-2-3-aa", "xoxc-9-8-7-bb"]);
  });
});
