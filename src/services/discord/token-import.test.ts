import { describe, expect, test } from "bun:test";
import { encryptCookieV10, fakeSystem } from "../../auth/app-import/fake-system.test-support.ts";
import { deriveSafeStorageKey } from "../../auth/app-import/keychain.ts";
import { decryptDiscordToken, discordTokenMaterial, isDiscordToken } from "./token-import.ts";

const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAA.BBBBBB.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const KEY = deriveSafeStorageKey("termsg-test");
const BLOB = "dQw4w9WgXcQ:" + Buffer.from(encryptCookieV10(TOKEN, KEY)).toString("base64");
const HOME = "/Users/test";
const LEVELDB = HOME + "/Library/Application Support/Discord/Local Storage/leveldb";

describe("isDiscordToken", () => {
  test("accepts a token shape and rejects noise", () => {
    expect(isDiscordToken(TOKEN)).toBe(true);
    expect(isDiscordToken("not-a-token")).toBe(false);
  });
});

describe("discordTokenMaterial", () => {
  test("finds the encrypted blob in the Discord app store", () => {
    const sys = fakeSystem({
      home: HOME,
      dirs: { [LEVELDB]: ["000003.log"] },
      files: { [LEVELDB + "/000003.log"]: "noise " + BLOB + " tail" },
    });
    const material = discordTokenMaterial(sys);
    expect(material?.store.label).toBe("Discord 앱");
    expect(material?.encrypted).toEqual([BLOB]);
    expect(material?.plaintext).toEqual([]);
  });

  test("returns undefined when no store holds token material", () => {
    const sys = fakeSystem({
      home: HOME,
      dirs: { [LEVELDB]: ["000003.log"] },
      files: { [LEVELDB + "/000003.log"]: "nothing useful" },
    });
    expect(discordTokenMaterial(sys)).toBeUndefined();
  });
});

describe("decryptDiscordToken", () => {
  test("decrypts the first blob that yields a token shape", () => {
    expect(decryptDiscordToken([BLOB], KEY)).toBe(TOKEN);
  });

  test("returns undefined when the key does not fit", () => {
    expect(decryptDiscordToken([BLOB], deriveSafeStorageKey("wrong"))).toBeUndefined();
  });
});
