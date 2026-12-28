import { Database } from "bun:sqlite";
import { createDecipheriv } from "node:crypto";

/** Chromium's macOS AES-128-CBC IV for Safe Storage values is sixteen spaces. */
const CHROMIUM_IV = Buffer.alloc(16, 0x20);

/**
 * Recent Chromium prepends a 32-byte SHA-256 of the cookie's host to the plaintext. That hash is
 * random bytes, so a non-printable byte in the first 32 is the tell; a printable prefix is the
 * cookie value itself and is kept.
 */
export function stripIntegrityHash(decrypted: Buffer): Buffer {
  if (decrypted.length <= 32) return decrypted;
  const prefixed = decrypted.subarray(0, 32).some((byte) => byte < 0x20 || byte > 0x7e);
  return prefixed ? decrypted.subarray(32) : decrypted;
}

/**
 * The decrypted bytes of a Chromium Safe Storage value: a `v10`/`v11` blob run through
 * AES-128-CBC under `key`, or the bytes unchanged when there is no encryption prefix (older
 * values). `undefined` for an empty input or when the key does not fit (wrong Safe Storage item).
 */
export function decryptChromiumBlob(encrypted: Uint8Array, key: Buffer): Buffer | undefined {
  const buf = Buffer.from(encrypted);
  if (buf.length === 0) return undefined;
  if (buf.length < 3) return buf;
  const prefix = buf.subarray(0, 3).toString("latin1");
  if (prefix !== "v10" && prefix !== "v11") return buf;
  try {
    const decipher = createDecipheriv("aes-128-cbc", key, CHROMIUM_IV);
    return Buffer.concat([decipher.update(buf.subarray(3)), decipher.final()]);
  } catch {
    return undefined;
  }
}

/**
 * The plaintext of a Chromium `encrypted_value`, with the 32-byte integrity-hash prefix removed.
 * `undefined` when the key does not fit.
 */
export function decryptCookieValue(encrypted: Uint8Array, key: Buffer): string | undefined {
  const decrypted = decryptChromiumBlob(encrypted, key);
  return decrypted === undefined ? undefined : stripIntegrityHash(decrypted).toString("utf8");
}

/**
 * The `encrypted_value` of the cookie `name` whose `host_key` ends with `hostSuffix`, read from a
 * copy of the SQLite database in memory. The original file is opened by neither Bun nor SQLite, so
 * the app's or browser's cookie store is never touched or locked.
 */
export function readCookieBlob(
  dbBytes: Uint8Array,
  hostSuffix: string,
  name: string,
): Uint8Array | undefined {
  const db = Database.deserialize(dbBytes, true);
  try {
    const rows = db
      .query<{ host_key: string; encrypted_value: Uint8Array }, [string]>(
        "SELECT host_key, encrypted_value FROM cookies WHERE name = ?",
      )
      .all(name);
    const match = rows.find(
      (row) => row.host_key === hostSuffix || row.host_key.endsWith(hostSuffix),
    );
    return match?.encrypted_value;
  } catch {
    return undefined;
  } finally {
    db.close();
  }
}
