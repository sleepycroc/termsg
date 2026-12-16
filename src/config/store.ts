import type { ServiceId } from "../core/types.ts";

/** Where secret credential fields live; never the config file. */
export interface CredentialStore {
  /** `null` when nothing is stored under this key. */
  get(service: ServiceId, key: string): Promise<string | null>;
  set(service: ServiceId, key: string, value: string): Promise<void>;
  delete(service: ServiceId, key: string): Promise<void>;
}

export const KEYCHAIN_SERVICE = "termsg";

const itemName = (service: ServiceId, key: string) => `${service}:${key}`;

/**
 * The OS credential store (macOS Keychain, libsecret, Windows Credential Manager) through
 * `Bun.secrets`. Items are named `<service>:<key>` under `keychainService`.
 */
export function keychainStore(keychainService: string = KEYCHAIN_SERVICE): CredentialStore {
  return {
    get: (service, key) =>
      Bun.secrets.get({ service: keychainService, name: itemName(service, key) }),
    set: (service, key, value) =>
      Bun.secrets.set({ service: keychainService, name: itemName(service, key), value }),
    async delete(service, key) {
      await Bun.secrets.delete({ service: keychainService, name: itemName(service, key) });
    },
  };
}

export interface MemoryStore extends CredentialStore {
  /** Every stored item, keyed `<service>:<key>`. */
  entries(): ReadonlyMap<string, string>;
}

export function memoryStore(): MemoryStore {
  const items = new Map<string, string>();
  return {
    get: async (service, key) => items.get(itemName(service, key)) ?? null,
    async set(service, key, value) {
      items.set(itemName(service, key), value);
    },
    async delete(service, key) {
      items.delete(itemName(service, key));
    },
    entries: () => new Map(items),
  };
}
