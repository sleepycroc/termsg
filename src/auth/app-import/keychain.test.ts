import { describe, expect, test } from "bun:test";
import { AppImportError } from "./errors.ts";
import { deriveSafeStorageKey, safeStorageKey } from "./keychain.ts";
import { fakeSystem } from "./fake-system.test-support.ts";

describe("deriveSafeStorageKey", () => {
  test("derives a 16-byte key with Chromium's PBKDF2 parameters", () => {
    const key = deriveSafeStorageKey("termsg-test");
    expect(key).toHaveLength(16);
    expect(key.toString("hex")).toBe("230bb99624793f49ad580529b8cceee3");
  });
});

describe("safeStorageKey", () => {
  test("derives the key from the keychain password", () => {
    const sys = fakeSystem({ keychain: { "Slack Safe Storage": "termsg-test" } });
    expect(safeStorageKey(sys, "Slack Safe Storage").toString("hex")).toBe(
      "230bb99624793f49ad580529b8cceee3",
    );
  });

  test("throws keychain-denied when the keychain lookup fails", () => {
    const sys = fakeSystem({ keychain: {} });
    expect(() => safeStorageKey(sys, "Slack Safe Storage")).toThrow(AppImportError);
    try {
      safeStorageKey(sys, "Slack Safe Storage");
    } catch (error) {
      if (error instanceof AppImportError) expect(error.failure).toBe("keychain-denied");
      else throw error;
    }
  });

  test("throws keychain-denied when the password is empty", () => {
    const sys = fakeSystem({ keychain: { "Slack Safe Storage": "" } });
    expect(() => safeStorageKey(sys, "Slack Safe Storage")).toThrow(AppImportError);
  });
});
