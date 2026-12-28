import { createCipheriv } from "node:crypto";
import type { ImportSystem } from "./system.ts";

export interface FakeSpec {
  readonly platform?: NodeJS.Platform;
  readonly home?: string;
  readonly files?: Readonly<Record<string, Uint8Array | string>>;
  readonly dirs?: Readonly<Record<string, readonly string[]>>;
  readonly keychain?: Readonly<Record<string, string>>;
}

export function fakeSystem(spec: FakeSpec = {}): ImportSystem {
  const files = spec.files ?? {};
  const dirs = spec.dirs ?? {};
  const keychain = spec.keychain ?? {};
  return {
    platform: spec.platform ?? "darwin",
    home: spec.home ?? "/Users/test",
    exists: (path) => path in files || path in dirs,
    listDir: (path) => dirs[path] ?? [],
    readFile: (path) => {
      const entry = files[path];
      if (entry === undefined) throw new Error(`no such file: ${path}`);
      return typeof entry === "string" ? new TextEncoder().encode(entry) : entry;
    },
    keychainPassword: (service) => {
      const password = keychain[service];
      if (password === undefined) throw new Error(`keychain miss: ${service}`);
      return password;
    },
  };
}

const COOKIE_IV = Buffer.alloc(16, 0x20);

export function encryptCookieV10(plaintext: string, key: Buffer, integrityHash = false): Buffer {
  const body = integrityHash
    ? Buffer.concat([Buffer.alloc(32, 0), Buffer.from(plaintext)])
    : Buffer.from(plaintext);
  const cipher = createCipheriv("aes-128-cbc", key, COOKIE_IV);
  return Buffer.concat([Buffer.from("v10"), cipher.update(body), cipher.final()]);
}
