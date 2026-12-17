import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Adapter,
  Credentials,
  LoginContext,
  LoginMethod,
  ServiceDefinition,
} from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import type { ServiceId } from "../core/types.ts";
import type { CliDeps, StartOptions } from "../main.ts";
import { createDemoAdapter } from "../services/demo/adapter.ts";
import { DEMO_SEED } from "../services/demo/data.ts";
import type { SessionServices } from "../tui/session.ts";
import { configPath } from "./file.ts";
import type { AskOptions, Prompter } from "./prompt.ts";
import { InputClosedError } from "./prompt.ts";
import { memoryStore, type MemoryStore } from "./store.ts";
import { DEFAULT_USER_AGENT } from "./user-agent.ts";

export const GOOD_TOKEN = "tok-s3cret-value";
export const FIXED_NOW = new Date("2026-12-15T21:30:00Z");

export interface FakeServiceOptions {
  readonly notice?: (credentials: Credentials) => string | undefined;
  readonly create?: (credentials: Credentials) => Adapter;
}

/** A service with one plain, one secret and one optional choice field; `GOOD_TOKEN` verifies. */
export function fakeService(id: ServiceId, options: FakeServiceOptions = {}): ServiceDefinition {
  return {
    id,
    credentials: [
      { key: "workspace", label: "Workspace", secret: false, help: "Your workspace name." },
      { key: "token", label: "Token", secret: true, help: "" },
      { key: "mode", label: "Mode", secret: false, help: "", optional: true, choices: ["a", "b"] },
    ],
    ...(options.notice === undefined ? {} : { notice: options.notice }),
    create: ({ credentials }) =>
      options.create?.(credentials) ?? createDemoAdapter(id, DEMO_SEED[id], () => FIXED_NOW),
    async verify({ credentials }) {
      if (credentials["token"] !== GOOD_TOKEN) throw new AdapterError("auth", "token rejected");
      return { account: `${credentials["workspace"] ?? "?"}-bot` };
    },
  };
}

/** The login steps of a context for a login that only waits: `ask` and `choose` reject. */
export const NO_STEPS: Pick<LoginContext, "userAgent" | "ask" | "choose" | "show"> = {
  userAgent: DEFAULT_USER_AGENT,
  ask: () => Promise.reject(new Error("this login asks nothing")),
  choose: () => Promise.reject(new Error("this login offers no choice")),
  show: () => {},
};

/** A `브라우저` method filling the token through the Slack OAuth app, with `overrides`. */
export function loginMethod(overrides: Partial<LoginMethod> = {}): LoginMethod {
  return {
    id: "browser",
    label: "브라우저",
    fills: ["token"],
    skips: [],
    provider: () => "slack",
    available: () => true,
    run: async () => ({ token: GOOD_TOKEN }),
    ...overrides,
  };
}

/**
 * `fakeService` whose one browser login fills the token through the Slack OAuth app; `overrides`
 * replace parts of the login, and `GOOD_TOKEN` is what `run` returns unless replaced.
 */
export function loginService(
  id: ServiceId,
  overrides: Partial<LoginMethod> = {},
  options: FakeServiceOptions = {},
): ServiceDefinition {
  return { ...fakeService(id, options), logins: [loginMethod(overrides)] };
}

/** Writes `body` as the config file, as an owner editing it by hand would. */
export async function writeRawConfig(configDir: string, body: unknown): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(configPath(configDir), JSON.stringify(body));
}

export async function rejectionOf(promise: Promise<unknown> | undefined): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

export interface ScriptedPrompter extends Prompter {
  readonly asked: readonly { readonly question: string; readonly options: AskOptions }[];
}

export function scriptedPrompter(answers: readonly string[]): ScriptedPrompter {
  const queue = [...answers];
  const asked: { question: string; options: AskOptions }[] = [];
  return {
    asked,
    async ask(question, options) {
      asked.push({ question, options });
      const answer = queue.shift();
      if (answer === undefined) throw new InputClosedError("no scripted answer left");
      return answer;
    },
  };
}

export interface Harness {
  readonly deps: CliDeps;
  readonly store: MemoryStore;
  readonly prompter: ScriptedPrompter;
  readonly configDir: string;
  readonly out: string[];
  readonly err: string[];
  readonly started: SessionServices[];
  readonly startOptions: StartOptions[];
  cleanup(): Promise<void>;
}

export interface HarnessOptions {
  readonly services: readonly ServiceDefinition[];
  readonly answers?: readonly string[];
  readonly startTui?: (services: SessionServices) => Promise<number>;
}

export async function harness(options: HarnessOptions): Promise<Harness> {
  const configDir = join(await mkdtemp(join(tmpdir(), "termsg-config-")), "termsg");
  const store = memoryStore();
  const out: string[] = [];
  const err: string[] = [];
  const started: SessionServices[] = [];
  const startOptions: StartOptions[] = [];
  const prompter = scriptedPrompter(options.answers ?? []);
  const deps: CliDeps = {
    services: options.services,
    store,
    configDir,
    prompter,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    log: () => {},
    startTui:
      options.startTui ??
      (async (services, startedWith) => {
        started.push(services);
        startOptions.push(startedWith);
        return 0;
      }),
  };
  return {
    deps,
    store,
    prompter,
    configDir,
    out,
    err,
    started,
    startOptions,
    cleanup: () => rm(join(configDir, ".."), { recursive: true, force: true }),
  };
}
