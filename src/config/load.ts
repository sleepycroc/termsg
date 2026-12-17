import type { Adapter, Credentials, ServiceDefinition } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import { AdapterError, type AdapterErrorKind } from "../core/errors.ts";
import { serviceNames } from "../core/services.ts";
import type { ServiceId } from "../core/types.ts";
import { ensureStateDir, readConfig, type ServiceEntry } from "./file.ts";
import type { CredentialStore } from "./store.ts";

export interface LoadEnv {
  readonly services: readonly ServiceDefinition[];
  readonly store: CredentialStore;
  readonly configDir: string;
  log(service: ServiceId, message: string): void;
}

async function loadCredentials(
  def: ServiceDefinition,
  entry: ServiceEntry,
  store: CredentialStore,
): Promise<Credentials> {
  const credentials: Record<string, string> = { ...entry.fields };
  for (const field of def.credentials.filter((f) => f.secret)) {
    const value = await store.get(def.id, field.key);
    if (value !== null) {
      credentials[field.key] = value;
    } else if (field.optional !== true) {
      throw new AdapterError(
        "auth",
        `${field.label} is missing from the keychain; run termsg connect ${serviceNames(def.id).en}`,
      );
    }
  }
  return credentials;
}

/** Stands in for a service that could not start, so the TUI shows its error line. */
function failedAdapter(service: ServiceId, cause: unknown): Adapter {
  const kind = cause instanceof AdapterError ? cause.kind : "unavailable";
  const message = `could not start: ${cause instanceof Error ? cause.message : String(cause)}`;
  const fail = () => Promise.reject(new AdapterError(kind, message, { cause }));
  return {
    listChats: fail,
    fetchMessages: fail,
    send: () => Promise.reject(new AdapterError("not_sent", `${service} ${message}`, { cause })),
    subscribe: () => () => {},
    close: () => Promise.resolve(),
  };
}

export interface LoadedService {
  readonly account: string;
  readonly adapter: Adapter;
  /** Why the adapter could not be built; `adapter` is then a failing stand-in. */
  readonly failure: AdapterErrorKind | undefined;
}

async function build(
  def: ServiceDefinition,
  entry: ServiceEntry,
  env: LoadEnv,
): Promise<LoadedService> {
  const { account } = entry;
  try {
    const credentials = await loadCredentials(def, entry, env.store);
    const stateDir = await ensureStateDir(env.configDir, def.id);
    const ctx = { credentials, stateDir, log: (message: string) => env.log(def.id, message) };
    return { account, adapter: def.create(ctx), failure: undefined };
  } catch (error) {
    const failure = error instanceof AdapterError ? error.kind : "unavailable";
    return { account, adapter: failedAdapter(def.id, error), failure };
  }
}

/** Builds the adapter of one saved service as `loadAdapters` does; `undefined` when it is not saved. */
export async function loadService(
  def: ServiceDefinition,
  env: LoadEnv,
): Promise<LoadedService | undefined> {
  const entry = (await readConfig(env.configDir)).services.get(def.id);
  return entry === undefined ? undefined : build(def, entry, env);
}

export interface LoadedServices {
  readonly adapters: AdapterMap;
  /** The account each connected service was saved with. */
  readonly accounts: ReadonlyMap<ServiceId, string>;
  /** The services whose adapter could not be built, with the error kind. */
  readonly failures: ReadonlyMap<ServiceId, AdapterErrorKind>;
}

/**
 * Builds an adapter for every connected service that has a definition. A service whose
 * credentials or adapter fail becomes a failing stand-in instead of stopping the others,
 * and is reported in `failures`.
 */
export async function loadAdapters(env: LoadEnv): Promise<LoadedServices> {
  const config = await readConfig(env.configDir);
  const connected = env.services.flatMap((def) => {
    const entry = config.services.get(def.id);
    return entry === undefined ? [] : [{ def, entry }];
  });
  const built = await Promise.all(
    connected.map(async ({ def, entry }) => [def.id, await build(def, entry, env)] as const),
  );
  return {
    adapters: new Map(built.map(([id, loaded]) => [id, loaded.adapter])),
    accounts: new Map(built.map(([id, loaded]) => [id, loaded.account])),
    failures: new Map(
      built.flatMap(([id, { failure }]) => (failure === undefined ? [] : [[id, failure] as const])),
    ),
  };
}
