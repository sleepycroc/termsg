import { describe, expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { runCli } from "./main.ts";

function capture(argv: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runCli(argv, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("runCli", () => {
  test("--version prints the package version", () => {
    expect(capture(["--version"])).toEqual({ code: 0, out: pkg.version, err: "" });
  });

  test("--help prints usage", () => {
    const result = capture(["--help"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Usage:");
    expect(result.out).toContain("termsg --version");
    expect(result.out).toContain("termsg --help");
  });

  test("no arguments fail with usage on stderr", () => {
    const result = capture([]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("Usage:");
  });

  test("unknown arguments fail with usage on stderr", () => {
    const result = capture(["--nope"]);
    expect(result.code).toBe(1);
    expect(result.out).toBe("");
    expect(result.err).toContain("unknown arguments: --nope");
  });
});
