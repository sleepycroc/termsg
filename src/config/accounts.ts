import { rm } from "node:fs/promises";
import type { CredentialField, Credentials, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { serviceCommands, serviceNames } from "../core/services.ts";
import type { ServiceId } from "../core/types.ts";
import { ensureStateDir, readConfig, stateDirOf, writeConfig } from "./file.ts";
import type { Prompter } from "./prompt.ts";
import type { CredentialStore } from "./store.ts";

export interface AccountsEnv {
  readonly services: readonly ServiceDefinition[];
  readonly store: CredentialStore;
  readonly configDir: string;
  readonly prompter: Prompter;
  out(text: string): void;
  err(text: string): void;
}

export const CONFIRM_WORD = "yes";

export function displayName(id: ServiceId): string {
  const names = serviceNames(id);
  return `${names.ko} (${names.en})`;
}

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

function questionFor(field: CredentialField): string {
  const choices = field.choices === undefined ? "" : ` [${field.choices.join("/")}]`;
  const optional = field.optional === true ? " (optional)" : "";
  return `${field.label}${choices}${optional}: `;
}

async function askField(field: CredentialField, env: AccountsEnv): Promise<string> {
  if (field.help !== "") env.out(field.help);
  for (;;) {
    const typed = await env.prompter.ask(questionFor(field), { secret: field.secret });
    const answer = field.secret ? typed : typed.trim();
    if (answer === "") {
      if (field.optional === true) return "";
      env.err(`${field.label} is required.`);
    } else if (field.choices !== undefined && !field.choices.includes(answer)) {
      env.err(`Choose one of: ${field.choices.join(", ")}`);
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
  env.out(notice);
  const answer = await env.prompter.ask(`Type "${CONFIRM_WORD}" to continue: `, { secret: false });
  return answer.trim() === CONFIRM_WORD;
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

/** Prompts, confirms the notice, verifies, and saves only when verification succeeds. */
export async function connect(def: ServiceDefinition, env: AccountsEnv): Promise<number> {
  const name = displayName(def.id);
  env.out(`Connecting ${name}`);
  const credentials = await askCredentials(def, env);
  if (!(await confirmNotice(def, credentials, env))) {
    env.err(`termsg: ${name} was not connected: the notice was not confirmed`);
    return 1;
  }
  const stateDir = await ensureStateDir(env.configDir, def.id);
  let account: string;
  try {
    ({ account } = await def.verify({ credentials, stateDir, log: (line) => env.err(line) }));
  } catch (error) {
    if (error instanceof AdapterError) {
      env.err(`termsg: could not connect ${name}: ${error.kind}: ${error.message}`);
      return 1;
    }
    throw error;
  }
  await save(def, credentials, account, env);
  env.out(`Connected ${name} as ${account}`);
  return 0;
}

/** Removes the config entry, every keychain item and the state directory of `def`. */
export async function disconnect(def: ServiceDefinition, env: AccountsEnv): Promise<number> {
  const config = await readConfig(env.configDir);
  for (const field of def.credentials) {
    if (field.secret) await env.store.delete(def.id, field.key);
  }
  await rm(stateDirOf(env.configDir, def.id), { recursive: true, force: true });
  const name = displayName(def.id);
  if (!config.services.has(def.id)) {
    env.out(`${name} was not connected`);
    return 0;
  }
  const services = new Map(config.services);
  services.delete(def.id);
  await writeConfig(env.configDir, { ...config, services });
  env.out(`Disconnected ${name}`);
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
