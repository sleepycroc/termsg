import { describe, expect, test } from "bun:test";
import { detectTriple, type PlatformProbe } from "./platform.ts";

const probe = (
  platform: string,
  arch: string,
  libc: { loaders?: readonly string[]; ldd?: string } = {},
): PlatformProbe => ({
  platform,
  arch,
  muslLoaders: async () => libc.loaders ?? [],
  lddVersion: async () => libc.ldd ?? "ldd (GNU libc) 2.39",
});

describe("detectTriple", () => {
  test.each([
    ["darwin", "arm64", {}, "arm64-macos"],
    ["darwin", "x64", {}, "x86_64-macos"],
    ["linux", "x64", {}, "x86_64-linux-gnu"],
    ["linux", "arm64", {}, "aarch64-linux-gnu"],
    ["linux", "x64", { loaders: ["ld-musl-x86_64.so.1"] }, "x86_64-linux-musl"],
    ["linux", "x64", { ldd: "musl libc (x86_64)\nVersion 1.2.5" }, "x86_64-linux-musl"],
    ["win32", "x64", {}, "x86_64-win32"],
  ] as const)("%s %s %j is %s", async (platform, arch, libc, triple) => {
    expect(await detectTriple(probe(platform, arch, libc))).toBe(triple);
  });
});
