import type { Credentials, ServiceDefinition } from "../core/adapter.ts";
import { readConfig, writeConfig } from "./file.ts";
import type { CredentialStore } from "./store.ts";

/** The part of `update` whose keys `def` declares as credential fields. */
export function declared(def: ServiceDefinition, update: Credentials): Record<string, string> {
  const keys = new Set(def.credentials.map((field) => field.key));
  return Object.fromEntries(Object.entries(update).filter(([key]) => keys.has(key)));
}

/**
 * Persists a running adapter's changed credentials: secrets to the store, the rest into
 * `services.<id>.fields`, keeping the account. A service no longer connected gets nothing back.
 */
export async function saveCredentials(
  def: ServiceDefinition,
  update: Credentials,
  env: { readonly store: CredentialStore; readonly configDir: string },
): Promise<void> {
  const changed = declared(def, update);
  const config = await readConfig(env.configDir);
  const entry = config.services.get(def.id);
  if (entry === undefined) return;
  const fields: Record<string, string> = {};
  for (const field of def.credentials) {
    const value = changed[field.key];
    if (value === undefined) continue;
    if (field.secret) await env.store.set(def.id, field.key, value);
    else fields[field.key] = value;
  }
  if (Object.keys(fields).length === 0) return;
  const services = new Map(config.services).set(def.id, {
    account: entry.account,
    fields: { ...entry.fields, ...fields },
  });
  await writeConfig(env.configDir, { ...config, services });
}
