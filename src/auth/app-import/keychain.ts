import { pbkdf2Sync } from "node:crypto";
import { AppImportError } from "./errors.ts";
import type { ImportSystem } from "./system.ts";

/** Chromium derives its macOS AES key as PBKDF2(password, "saltysalt", 1003, 16, SHA-1). */
export function deriveSafeStorageKey(password: string): Buffer {
  return pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

/**
 * The AES key for a store's encrypted secrets, from its "Safe Storage" keychain item. The keychain
 * prompt shows here; a denial or a missing item becomes a `keychain-denied` `AppImportError`.
 */
export function safeStorageKey(sys: ImportSystem, service: string): Buffer {
  let password: string;
  try {
    password = sys.keychainPassword(service).trim();
  } catch (error) {
    throw new AppImportError("keychain-denied", `keychain denied for "${service}"`, {
      cause: error,
    });
  }
  if (password === "") {
    throw new AppImportError("keychain-denied", `keychain returned no password for "${service}"`);
  }
  return deriveSafeStorageKey(password);
}
