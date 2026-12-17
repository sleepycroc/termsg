import { rm, stat } from "node:fs/promises";
import type { CredentialField, Credentials, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { serviceCommands, serviceNames } from "../core/services.ts";
import type { ServiceId } from "../core/types.ts";
import { ensureStateDir, readConfig, stateDirOf, writeConfig } from "./file.ts";
import type { Prompter } from "./prompt.ts";
import type { CredentialStore } from "./store.ts";

/** What the connect and disconnect flows say, and which answers confirm a notice. */
export interface AccountTexts {
  name(id: ServiceId): string;
  connecting(name: string): string;
  /** Printed before a field is asked; `undefined` prints nothing. */
  fieldNotice(field: CredentialField): string | undefined;
  question(field: CredentialField): string;
  required(field: CredentialField): string;
  chooseOneOf(choices: readonly string[]): string;
  readonly confirmQuestion: string;
  /** Offered as choices for the confirmation, if the prompter can show them. */
  readonly confirmChoices: readonly string[] | undefined;
  readonly confirmWords: readonly string[];
  notConfirmed(name: string): string;
  failed(name: string, error: AdapterError): string;
  connected(name: string, account: string): string;
  notConnected(name: string): string;
  disconnected(name: string): string;
}

export interface AccountsEnv {
  readonly services: readonly ServiceDefinition[];
  readonly store: CredentialStore;
  readonly configDir: string;
  readonly prompter: Prompter;
  out(text: string): void;
  err(text: string): void;
  /** Messages and confirm words; `CLI_TEXTS` when absent. */
  readonly texts?: AccountTexts;
  /** Aborts a connect while it verifies; an aborted attempt saves nothing. */
  readonly signal?: AbortSignal;
}

export function displayName(id: ServiceId): string {
  const names = serviceNames(id);
  return `${names.ko} (${names.en})`;
}

function questionFor(field: CredentialField): string {
  const choices = field.choices === undefined ? "" : ` [${field.choices.join("/")}]`;
  const optional = field.optional === true ? " (optional)" : "";
  return `${field.label}${choices}${optional}: `;
}

/** The command line's English messages; only `yes` confirms a notice. */
export const CLI_TEXTS: AccountTexts = {
  name: displayName,
  connecting: (name) => `Connecting ${name}`,
  fieldNotice: (field) => (field.help === "" ? undefined : field.help),
  question: questionFor,
  required: (field) => `${field.label} is required.`,
  chooseOneOf: (choices) => `Choose one of: ${choices.join(", ")}`,
  confirmQuestion: 'Type "yes" to continue: ',
  confirmChoices: undefined,
  confirmWords: ["yes"],
  notConfirmed: (name) => `termsg: ${name} was not connected: the notice was not confirmed`,
  failed: (name, error) => `termsg: could not connect ${name}: ${error.kind}: ${error.message}`,
  connected: (name, account) => `Connected ${name} as ${account}`,
  notConnected: (name) => `${name} was not connected`,
  disconnected: (name) => `Disconnected ${name}`,
};

const textsOf = (env: AccountsEnv): AccountTexts => env.texts ?? CLI_TEXTS;

export function findService(
  services: readonly ServiceDefinition[],
  word: string,
): ServiceDefinition | undefined {
  const wanted = word.toLowerCase();
  return services.find((def) => def.id === wanted || serviceCommands(def.id).includes(wanted));
}

export function listServices(services: readonly ServiceDefinition[]): string {
  return services.length === 0
    ? "No services are available yet."
    : `Services: ${services.map((def) => `${serviceNames(def.id).en} (${serviceNames(def.id).ko})`).join(", ")}`;
}

async function askField(field: CredentialField, env: AccountsEnv): Promise<string> {
  const texts = textsOf(env);
  const notice = texts.fieldNotice(field);
  if (notice !== undefined) env.out(notice);
  const choices = field.choices === undefined ? {} : { choices: field.choices };
  for (;;) {
    const typed = await env.prompter.ask(texts.question(field), {
      secret: field.secret,
      ...choices,
    });
    const answer = field.secret ? typed : typed.trim();
    if (answer === "") {
      if (field.optional === true) return "";
      env.err(texts.required(field));
    } else if (field.choices !== undefined && !field.choices.includes(answer)) {
      env.err(texts.chooseOneOf(field.choices));
    } else {
      return answer;
    }
  }
}

async function askCredentials(def: ServiceDefinition, env: AccountsEnv): Promise<Credentials> {
  const credentials: Record<string, string> = {};
  for (const field of def.credentials) {
    const answer = await askField(field, env);
    if (answer !== "") credentials[field.key] = answer;
  }
  return credentials;
}

async function confirmNotice(
  def: ServiceDefinition,
  credentials: Credentials,
  env: AccountsEnv,
): Promise<boolean> {
  const notice = def.notice?.(credentials);
  if (notice === undefined) return true;
  const texts = textsOf(env);
  env.out(notice);
  const choices = texts.confirmChoices === undefined ? {} : { choices: texts.confirmChoices };
  const answer = await env.prompter.ask(texts.confirmQuestion, { secret: false, ...choices });
  return texts.confirmWords.includes(answer.trim());
}

async function save(
  def: ServiceDefinition,
  credentials: Credentials,
  account: string,
  env: AccountsEnv,
): Promise<void> {
  const fields: Record<string, string> = {};
  for (const field of def.credentials) {
    const value = credentials[field.key];
    if (field.secret) {
      await (value === undefined
        ? env.store.delete(def.id, field.key)
        : env.store.set(def.id, field.key, value));
    } else if (value !== undefined) {
      fields[field.key] = value;
    }
  }
  const config = await readConfig(env.configDir);
  const services = new Map(config.services).set(def.id, { account, fields });
  await writeConfig(env.configDir, { ...config, services });
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** `promise`, or a rejection with the abort reason as soon as `signal` aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * Prompts, confirms the notice, verifies, and saves only when verification succeeds and
 * `env.signal` has not aborted. A state directory this attempt created is removed unless it saved.
 */
export async function connect(def: ServiceDefinition, env: AccountsEnv): Promise<number> {
  const texts = textsOf(env);
  const name = texts.name(def.id);
  env.out(texts.connecting(name));
  const credentials = await askCredentials(def, env);
  if (!(await confirmNotice(def, credentials, env))) {
    env.err(texts.notConfirmed(name));
    return 1;
  }
  const existed = await isDirectory(stateDirOf(env.configDir, def.id));
  const stateDir = await ensureStateDir(env.configDir, def.id);
  const signal = env.signal ?? new AbortController().signal;
  // A verify still running after a cancel must not print into the flow it left.
  const log = (line: string) => {
    if (!signal.aborted) env.err(line);
  };
  let saved = false;
  try {
    let account: string;
    try {
      const verified = def.verify({ credentials, stateDir, log, signal });
      ({ account } = await untilAborted(verified, env.signal));
    } catch (error) {
      if (error instanceof AdapterError) {
        env.err(texts.failed(name, error));
        return 1;
      }
      throw error;
    }
    env.signal?.throwIfAborted();
    await save(def, credentials, account, env);
    saved = true;
    env.out(texts.connected(name, account));
    return 0;
  } finally {
    if (!saved && !existed) await rm(stateDir, { recursive: true, force: true });
  }
}

/** Removes the config entry, every keychain item and the state directory of `def`. */
export async function disconnect(def: ServiceDefinition, env: AccountsEnv): Promise<number> {
  const texts = textsOf(env);
  const config = await readConfig(env.configDir);
  for (const field of def.credentials) {
    if (field.secret) await env.store.delete(def.id, field.key);
  }
  await rm(stateDirOf(env.configDir, def.id), { recursive: true, force: true });
  const name = texts.name(def.id);
  if (!config.services.has(def.id)) {
    env.out(texts.notConnected(name));
    return 0;
  }
  const services = new Map(config.services);
  services.delete(def.id);
  await writeConfig(env.configDir, { ...config, services });
  env.out(texts.disconnected(name));
  return 0;
}

/** One line per known service; prints accounts only, never credential values. */
export async function status(env: AccountsEnv): Promise<number> {
  const config = await readConfig(env.configDir);
  if (env.services.length === 0) env.out(listServices(env.services));
  for (const def of env.services) {
    const entry = config.services.get(def.id);
    env.out(
      `${displayName(def.id)}: ${entry === undefined ? "not connected" : `connected as ${entry.account}`}`,
    );
  }
  return 0;
}
