import { rm, stat } from "node:fs/promises";
import type { Credentials, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { serviceCommands, serviceNames } from "../core/services.ts";
import { displayName, textsOf, type AccountsEnv } from "./accounts-env.ts";
import { askCredentials, confirmed, mergeInto, untilAborted, type Typed } from "./ask.ts";
import {
  ensureStateDir,
  networkOf,
  readConfig,
  stateDirOf,
  writeConfig,
  type Config,
} from "./file.ts";
import { storedCredentials } from "./load.ts";
import { parseOAuth, withClient } from "./oauth.ts";
import { userAgentOf } from "./user-agent.ts";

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

async function confirmNotice(
  def: ServiceDefinition,
  credentials: Credentials,
  env: AccountsEnv,
): Promise<boolean> {
  const notice = def.notice?.(credentials);
  if (notice === undefined) return true;
  env.out(notice);
  return confirmed(env);
}

/** Saves the credentials and the account, and a Client ID typed in this connect. */
async function save(
  def: ServiceDefinition,
  { credentials, client }: Typed,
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
  const oauth =
    client === undefined ? {} : { oauth: withClient(config.oauth, client.provider, client.client) };
  await writeConfig(env.configDir, { ...config, services, ...oauth });
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** The typed credentials and the verified account, or `undefined` when the notice was refused. */
async function attempt(
  def: ServiceDefinition,
  env: AccountsEnv,
  config: Config,
  stateDir: string,
): Promise<{ typed: Typed; account: string } | undefined> {
  const signal = env.signal ?? new AbortController().signal;
  // A login or verify still running after a cancel must not print into the flow it left.
  const log = (line: string) => {
    if (!signal.aborted) env.err(line);
  };
  const { browserPath } = config;
  const network = networkOf(env.configDir, config);
  const oauth = parseOAuth(config.oauth);
  const userAgent = userAgentOf(config.userAgent);
  const entry = config.services.get(def.id);
  const previous = entry === undefined ? undefined : await storedCredentials(def, entry, env.store);
  const typed = await askCredentials(def, env, {
    oauth,
    browserPath,
    userAgent,
    previous,
    stateDir,
    signal,
    log,
    network,
  });
  if (!typed.noticeConfirmed && !(await confirmNotice(def, typed.credentials, env))) {
    return undefined;
  }
  env.working?.("verifying");
  const { credentials } = typed;
  const saveCredentials = mergeInto(def, credentials);
  const verified = def.verify({
    credentials,
    stateDir,
    log,
    signal,
    network,
    oauth: typed.oauth,
    saveCredentials,
  });
  const { account } = await untilAborted(verified, env.signal);
  return { typed, account };
}

/**
 * Prompts (or logs in through the browser), confirms the notice, verifies, and saves only when
 * verification succeeds and `env.signal` has not aborted. A state directory this attempt created
 * is removed unless it saved.
 */
export async function connect(def: ServiceDefinition, env: AccountsEnv): Promise<number> {
  const texts = textsOf(env);
  const name = texts.name(def.id);
  env.out(texts.connecting(name));
  const config = await readConfig(env.configDir);
  const existed = await isDirectory(stateDirOf(env.configDir, def.id));
  const stateDir = await ensureStateDir(env.configDir, def.id);
  let saved = false;
  try {
    let done: Awaited<ReturnType<typeof attempt>>;
    try {
      done = await attempt(def, env, config, stateDir);
    } catch (error) {
      if (error instanceof AdapterError) {
        env.err(texts.failed(name, error));
        return 1;
      }
      throw error;
    }
    if (done === undefined) {
      env.err(texts.notConfirmed(name));
      return 1;
    }
    const { typed, account } = done;
    env.signal?.throwIfAborted();
    await save(def, typed, account, env);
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
