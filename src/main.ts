#!/usr/bin/env bun
import { homedir } from "node:os";
import pkg from "../package.json" with { type: "json" };
import {
  connect,
  disconnect,
  findService,
  listServices,
  status,
  type AccountsEnv,
} from "./config/accounts.ts";
import { ConfigError, defaultConfigDir, logFile } from "./config/file.ts";
import { loadAdapters, type LoadEnv } from "./config/load.ts";
import { InputClosedError, terminalPrompter } from "./config/prompt.ts";
import { keychainStore } from "./config/store.ts";
import type { AdapterMap } from "./core/effects.ts";
import { createDemoAdapters } from "./services/demo/adapter.ts";
import { serviceDefinitions } from "./services/registry.ts";

export interface CliDeps extends AccountsEnv, LoadEnv {
  /** Resolves to the exit status: 0 after the user quits, 128 + n after closing signal n. */
  startTui(adapters: AdapterMap, options: { readonly demo: boolean }): Promise<number>;
}

const usage = `termsg ${pkg.version} - every messenger in one terminal UI

Usage:
  termsg                         start the terminal UI with the connected services
  termsg connect <service>       link a service (secrets go to the system keychain)
  termsg disconnect <service>    unlink a service and delete its stored secrets
  termsg status                  show which services are connected
  termsg --demo                  start the terminal UI with demo chats
  termsg --version               print the version
  termsg --help                  show this help`;

async function withService(
  word: string,
  deps: CliDeps,
  run: (def: CliDeps["services"][number]) => Promise<number>,
): Promise<number> {
  const def = findService(deps.services, word);
  if (def === undefined) {
    deps.err(`termsg: unknown service: ${word}`);
    deps.err(listServices(deps.services));
    return 1;
  }
  return run(def);
}

async function startConnected(deps: CliDeps): Promise<number> {
  const adapters = await loadAdapters(deps);
  if (adapters.size === 0) {
    deps.out("No services are connected. Run `termsg connect <service>` to link one.");
    deps.out(listServices(deps.services));
    return 1;
  }
  return deps.startTui(adapters, { demo: false });
}

async function dispatch(argv: readonly string[], deps: CliDeps): Promise<number> {
  const [first, ...rest] = argv;
  const [service] = rest;
  if (first === undefined) return startConnected(deps);
  if (first === "--version" && rest.length === 0) {
    deps.out(pkg.version);
    return 0;
  }
  if (first === "--help" && rest.length === 0) {
    deps.out(usage);
    return 0;
  }
  if (first === "--demo" && rest.length === 0) {
    return deps.startTui(createDemoAdapters(), { demo: true });
  }
  if (first === "status" && rest.length === 0) return status(deps);
  if (first === "connect" && service !== undefined && rest.length === 1) {
    return withService(service, deps, (def) => connect(def, deps));
  }
  if (first === "disconnect" && service !== undefined && rest.length === 1) {
    return withService(service, deps, (def) => disconnect(def, deps));
  }
  deps.err(`termsg: unknown arguments: ${argv.join(" ")}`);
  deps.err(usage);
  return 1;
}

export async function runCli(argv: readonly string[], deps: CliDeps): Promise<number> {
  try {
    return await dispatch(argv, deps);
  } catch (error) {
    if (error instanceof ConfigError || error instanceof InputClosedError) {
      deps.err(`termsg: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  const configDir = defaultConfigDir(process.env, homedir());
  process.exitCode = await runCli(process.argv.slice(2), {
    services: serviceDefinitions,
    store: keychainStore(),
    configDir,
    prompter: terminalPrompter(process.stdin, process.stdout),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    log: logFile(configDir),
    startTui: async (adapters, options) => {
      const { startTui } = await import("./tui/start.tsx");
      // An adapter still holding a socket must not keep termsg alive once its screen is gone.
      process.exit(await startTui(adapters, {}, options));
    },
  });
}
