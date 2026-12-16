#!/usr/bin/env bun
import pkg from "../package.json" with { type: "json" };

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
}

const usage = `termsg ${pkg.version} - every messenger in one terminal UI

Usage:
  termsg --version    print the version
  termsg --help       show this help`;

export function runCli(argv: readonly string[], io: CliIo): number {
  const [first, ...rest] = argv;
  if (first === "--version" && rest.length === 0) {
    io.out(pkg.version);
    return 0;
  }
  if (first === "--help" && rest.length === 0) {
    io.out(usage);
    return 0;
  }
  io.err(
    first === undefined
      ? "termsg: the terminal UI is not available yet"
      : `termsg: unknown arguments: ${argv.join(" ")}`,
  );
  io.err(usage);
  return 1;
}

if (import.meta.main) {
  process.exitCode = runCli(process.argv.slice(2), {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  });
}
