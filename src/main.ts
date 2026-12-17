#!/usr/bin/env bun
import { homedir } from "node:os";
import pkg from "../package.json" with { type: "json" };
import { CLI_TEXTS, textsOf, type AccountsEnv } from "./config/accounts-env.ts";
import { connect, disconnect, findService, listServices, status } from "./config/accounts.ts";
import { ConfigError, defaultConfigDir, logFile, readConfig } from "./config/file.ts";
import { loadAdapters, type LoadEnv } from "./config/load.ts";
import { InputClosedError, terminalPrompter } from "./config/prompt.ts";
import { cliSteps } from "./config/steps.ts";
import { keychainStore } from "./config/store.ts";
import { DEFAULT_TUI_MODE, parseTuiMode, TUI_MODES, type TuiMode } from "./config/tui-mode.ts";
import { createDemoAdapters } from "./services/demo/adapter.ts";
import { serviceDefinitions } from "./services/registry.ts";
import { demoServices, type SessionServices } from "./tui/session.ts";

export interface CliDeps extends AccountsEnv, LoadEnv {
  /** Resolves to the exit status: 0 after the user quits, 128 + n after closing signal n. */
  startTui(services: SessionServices, options: StartOptions): Promise<number>;
  /** Calls `listener` on Ctrl+C (SIGINT) until the returned function removes it. */
  onInterrupt?(listener: () => void): () => void;
}

export interface StartOptions {
  readonly mode: TuiMode;
  /** The config's `chatPageSize` as written; the TUI checks it. */
  readonly chatPageSize?: unknown;
}

/** Bad command-line usage, as opposed to a command that ran and failed. */
const USAGE_ERROR = 2;
const TUI_MODE_FLAG = "--tui-mode";

const usage = `termsg ${pkg.version} - every messenger in one terminal UI

Usage:
  termsg                         start the terminal UI (connect services there with /연결)
  termsg connect <service>       link a service (secrets go to the system keychain)
  termsg disconnect <service>    unlink a service and delete its stored secrets
  termsg status                  show which services are connected
  termsg --demo                  start the terminal UI with demo chats
  termsg [--demo] --tui-mode <${TUI_MODES.join("|")}>
                                 start in that mode (default: the config's tuiMode, else ${DEFAULT_TUI_MODE})
  termsg --version               print the version
  termsg --help                  show this help`;

/** The real `CliDeps.onInterrupt`: a SIGINT listener on this process until the returned call. */
export function onSigint(listener: () => void): () => void {
  process.on("SIGINT", listener);
  return () => process.off("SIGINT", listener);
}

/**
 * `termsg connect`: while a browser login runs it says how to cancel, and Ctrl+C then cancels it
 * like Ctrl+C at a prompt; the handler is removed as soon as the login settles.
 */
function connectFromShell(def: CliDeps["services"][number], deps: CliDeps): Promise<number> {
  const controller = new AbortController();
  const interrupt = () => controller.abort(new InputClosedError("cancelled"));
  let release: (() => void) | undefined;
  return connect(def, {
    ...deps,
    signal: controller.signal,
    working(work) {
      release?.();
      release = undefined;
      if (work !== "login") return;
      deps.out(textsOf(deps).loginWorking);
      release = deps.onInterrupt?.(interrupt);
    },
  }).finally(() => release?.());
}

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

type ModeFlag =
  | { readonly kind: "absent" }
  | { readonly kind: "set"; readonly mode: TuiMode }
  | { readonly kind: "invalid"; readonly value: string | undefined };

/** Takes `--tui-mode <mode>` or `--tui-mode=<mode>` out of `argv`. */
function takeModeFlag(argv: readonly string[]): { flag: ModeFlag; rest: readonly string[] } {
  const index = argv.findIndex(
    (arg) => arg === TUI_MODE_FLAG || arg.startsWith(`${TUI_MODE_FLAG}=`),
  );
  const arg = argv[index];
  if (arg === undefined) return { flag: { kind: "absent" }, rest: argv };
  const joined = arg !== TUI_MODE_FLAG;
  const value = joined ? arg.slice(TUI_MODE_FLAG.length + 1) : argv[index + 1];
  const rest = argv.toSpliced(index, joined ? 1 : 2);
  const mode = parseTuiMode(value);
  return { flag: mode === undefined ? { kind: "invalid", value } : { kind: "set", mode }, rest };
}

/** The flag wins; else the config's `tuiMode`, where an invalid value falls back with a notice. */
function chooseMode(flag: ModeFlag, tuiMode: unknown, deps: CliDeps): TuiMode {
  if (flag.kind === "set") return flag.mode;
  if (tuiMode === undefined) return DEFAULT_TUI_MODE;
  const mode = parseTuiMode(tuiMode);
  if (mode !== undefined) return mode;
  deps.err(
    `termsg: tuiMode in the config must be ${TUI_MODES.map((m) => `"${m}"`).join(" or ")}, not ${JSON.stringify(tuiMode)}; using ${DEFAULT_TUI_MODE}`,
  );
  return DEFAULT_TUI_MODE;
}

/** The TUI's options from the flag and the config file. */
async function startOptions(flag: ModeFlag, deps: CliDeps): Promise<StartOptions> {
  const { tuiMode, chatPageSize } = await readConfig(deps.configDir);
  const mode = chooseMode(flag, tuiMode, deps);
  return chatPageSize === undefined ? { mode } : { mode, chatPageSize };
}

/** Starts the TUI even with nothing connected; `/연결` connects services there. */
async function startConnected(deps: CliDeps, flag: ModeFlag): Promise<number> {
  const loaded = await loadAdapters(deps);
  const { services, store, configDir } = deps;
  const config = { services, store, configDir, log: deps.log.bind(deps) };
  return deps.startTui({ loaded, config }, await startOptions(flag, deps));
}

async function dispatch(argv: readonly string[], deps: CliDeps): Promise<number> {
  const { flag, rest: args } = takeModeFlag(argv);
  if (flag.kind === "invalid") {
    const got = flag.value === undefined || flag.value === "" ? "no value" : flag.value;
    deps.err(`termsg: ${TUI_MODE_FLAG} takes ${TUI_MODES.join(" or ")}; got ${got}`);
    deps.err(usage);
    return USAGE_ERROR;
  }
  const [first, ...rest] = args;
  const [service] = rest;
  if (first === undefined) return startConnected(deps, flag);
  if (first === "--demo" && rest.length === 0) {
    const services = demoServices(createDemoAdapters());
    return deps.startTui(services, await startOptions(flag, deps));
  }
  if (flag.kind === "set") return unknownArguments(argv, deps);
  if (first === "--version" && rest.length === 0) {
    deps.out(pkg.version);
    return 0;
  }
  if (first === "--help" && rest.length === 0) {
    deps.out(usage);
    return 0;
  }
  if (first === "status" && rest.length === 0) return status(deps);
  if (first === "connect" && service !== undefined && rest.length === 1) {
    return withService(service, deps, (def) => connectFromShell(def, deps));
  }
  if (first === "disconnect" && service !== undefined && rest.length === 1) {
    return withService(service, deps, (def) => disconnect(def, deps));
  }
  return unknownArguments(argv, deps);
}

function unknownArguments(argv: readonly string[], deps: CliDeps): number {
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
    show: cliSteps(
      CLI_TEXTS,
      (text) => console.log(text),
      () => process.stdout.columns ?? 80,
    ),
    log: logFile(configDir),
    onInterrupt: onSigint,
    startTui: async (services, options) => {
      const { startTui } = await import("./tui/start.tsx");
      // An adapter still holding a socket must not keep termsg alive once its screen is gone.
      process.exit(await startTui(services, {}, options));
    },
  });
}
