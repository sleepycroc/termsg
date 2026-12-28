import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { decryptCookieValue, readCookieBlob, stripIntegrityHash } from "./cookies.ts";
import { deriveSafeStorageKey } from "./keychain.ts";
import { encryptCookieV10 } from "./fake-system.test-support.ts";

const KEY = deriveSafeStorageKey("termsg-test");

function cookiesDb(rows: readonly { host: string; name: string; value: Uint8Array }[]): Uint8Array {
  const db = new Database(":memory:");
  db.run("CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
  for (const row of rows) {
    db.query("INSERT INTO cookies VALUES (?, ?, ?)").run(row.host, row.name, row.value);
  }
  const bytes = db.serialize();
  db.close();
  return bytes;
}

describe("decryptCookieValue", () => {
  test("decrypts a v10 value", () => {
    expect(decryptCookieValue(encryptCookieV10("d-value", KEY), KEY)).toBe("d-value");
  });

  test("strips the 32-byte integrity hash prefix", () => {
    expect(decryptCookieValue(encryptCookieV10("d-value", KEY, true), KEY)).toBe("d-value");
  });

  test("returns an unencrypted legacy value unchanged", () => {
    expect(decryptCookieValue(new TextEncoder().encode("legacy"), KEY)).toBe("legacy");
  });

  test("returns undefined when the key does not fit", () => {
    const wrong = deriveSafeStorageKey("other");
    expect(decryptCookieValue(encryptCookieV10("d-value", KEY), wrong)).toBeUndefined();
  });
});

describe("stripIntegrityHash", () => {
  test("keeps a printable-prefixed value", () => {
    expect(stripIntegrityHash(Buffer.from("printable-value")).toString()).toBe("printable-value");
  });
});

describe("readCookieBlob", () => {
  test("reads the cookie whose host matches the suffix", () => {
    const db = cookiesDb([
      { host: ".other.com", name: "d", value: encryptCookieV10("wrong", KEY) },
      { host: ".slack.com", name: "d", value: encryptCookieV10("right", KEY) },
    ]);
    const blob = readCookieBlob(db, ".slack.com", "d");
    expect(blob).toBeDefined();
    expect(decryptCookieValue(blob ?? new Uint8Array(), KEY)).toBe("right");
  });

  test("returns undefined when no row matches the name", () => {
    const db = cookiesDb([
      { host: ".slack.com", name: "other", value: encryptCookieV10("x", KEY) },
    ]);
    expect(readCookieBlob(db, ".slack.com", "d")).toBeUndefined();
  });
});
