import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { handleKey, loadContacts } from "./contacts.ts";
import { contactsDb, tempDir } from "./fixtures.test-support.ts";

const dirs: { remove(): void }[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) dir.remove();
});

function fixtureBooks(): string[] {
  const dir = tempDir();
  dirs.push(dir);
  const a = join(dir.path, "a.abcddb");
  const b = join(dir.path, "b.abcddb");
  contactsDb(a, [
    { first: "엄마", phones: ["010-1234-5678"] },
    { first: "Jane", last: "Doe", emails: ["Jane.Doe@Example.com"] },
  ]);
  contactsDb(b, [{ first: "철수", last: "김", phones: ["+82 10 9999 0000"] }]);
  return [a, b];
}

describe("handleKey", () => {
  test("normalizes phone numbers to their last ten digits and lowercases emails", () => {
    expect(handleKey("+82 10-1234-5678")).toBe(handleKey("010 1234 5678"));
    expect(handleKey("Jane.Doe@Example.com")).toBe("jane.doe@example.com");
  });
});

describe("loadContacts", () => {
  test("resolves handles across every AddressBook source", () => {
    const book = loadContacts(fixtureBooks(), () => undefined);
    expect(book.name("+821012345678")).toBe("엄마");
    expect(book.name("jane.doe@example.com")).toBe("Jane Doe");
    expect(book.name("01099990000")).toBe("김철수");
  });

  test("falls back to the raw handle", () => {
    expect(loadContacts(fixtureBooks(), () => undefined).name("+15550001111")).toBe("+15550001111");
  });

  test("reports and skips unreadable databases", () => {
    const failed: string[] = [];
    const missing = join(fixtureBooks()[0] ?? "", "..", "missing.abcddb");
    const book = loadContacts([missing, ...fixtureBooks()], (path) => failed.push(path));
    expect(failed).toEqual([missing]);
    expect(book.name("010-1234-5678")).toBe("엄마");
  });
});
