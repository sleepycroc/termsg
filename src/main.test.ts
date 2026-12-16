import { describe, expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { SERVICE_IDS } from "./core/types.ts";
import type { AdapterMap } from "./core/effects.ts";
import { runCli } from "./main.ts";

async function capture(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const started: AdapterMap[] = [];
  const code = await runCli(argv, {
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    startTui: async (adapters) => {
      started.push(adapters);
    },
  });
  return { code, out: out.join("\n"), err: err.join("\n"), started };
}

describe("runCli", () => {
  test("--version prints the package version", async () => {
    const result = await capture(["--version"]);
    expect({ code: result.code, out: result.out, err: result.err }).toEqual({
      code: 0,
      out: pkg.version,
      err: "",
    });
  });

  test("--help prints usage", async () => {
    const result = await capture(["--help"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Usage:");
    expect(result.out).toContain("termsg --version");
    expect(result.out).toContain("termsg --help");
    expect(result.out).toContain("termsg --demo");
  });

  test("--demo starts the TUI with a demo adapter for every service", async () => {
    const result = await capture(["--demo"]);
    expect(result.code).toBe(0);
    expect(result.started).toHaveLength(1);
    expect([...(result.started[0]?.keys() ?? [])].toSorted()).toEqual(SERVICE_IDS.toSorted());
    expect(await result.started[0]?.get("kakao")?.listChats()).toContainEqual(
      expect.objectContaining({ title: "엄마" }),
    );
  });

  test("no arguments fail with usage on stderr", async () => {
    const result = await capture([]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Usage:");
    expect(result.started).toHaveLength(0);
  });

  test("unknown arguments fail with usage on stderr", async () => {
    const result = await capture(["--nope"]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain("unknown arguments: --nope");
  });
});
