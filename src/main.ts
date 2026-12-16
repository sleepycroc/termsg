#!/usr/bin/env bun
import pkg from "../package.json" with { type: "json" };
import type { AdapterMap } from "./core/effects.ts";
import { createDemoAdapters } from "./services/demo/adapter.ts";

export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  startTui(adapters: AdapterMap): Promise<void>;
}

const usage = `termsg ${pkg.version} - every messenger in one terminal UI

Usage:
  termsg --demo       start the terminal UI with demo chats
  termsg --version    print the version
  termsg --help       show this help`;

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const [first, ...rest] = argv;
  if (first === "--version" && rest.length === 0) {
    io.out(pkg.version);
    return 0;
  }
  if (first === "--help" && rest.length === 0) {
    io.out(usage);
    return 0;
  }
  if (first === "--demo" && rest.length === 0) {
    await io.startTui(createDemoAdapters());
    return 0;
  }
  io.err(
    first === undefined
      ? "termsg: connecting real services is not available yet (try --demo)"
      : `termsg: unknown arguments: ${argv.join(" ")}`,
  );
  io.err(usage);
  return 1;
}

if (import.meta.main) {
  process.exitCode = await runCli(process.argv.slice(2), {
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    startTui: async (adapters) => (await import("./tui/start.tsx")).startTui(adapters),
  });
}
