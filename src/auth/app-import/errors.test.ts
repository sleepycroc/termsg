import { describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { AppImportError, importAdapterError } from "./errors.ts";

describe("importAdapterError", () => {
  test("maps keychain denial to a permission error that names the fallback methods", () => {
    const mapped = importAdapterError(
      new AppImportError("keychain-denied", "denied"),
      "슬랙",
      "이메일 코드",
    );
    expect(mapped).toBeInstanceOf(AdapterError);
    expect(mapped.kind).toBe("permission");
    expect(mapped.message).toContain("이메일 코드");
  });

  test("maps a missing login to an auth error naming the app", () => {
    const mapped = importAdapterError(new AppImportError("no-login", "none"), "디코", "QR");
    expect(mapped.kind).toBe("auth");
    expect(mapped.message).toContain("디코");
    expect(mapped.message).toContain("QR");
  });

  test("maps an unsupported platform to an unsupported error", () => {
    expect(importAdapterError(new AppImportError("unsupported", "x"), "슬랙", "QR").kind).toBe(
      "unsupported",
    );
  });
});
