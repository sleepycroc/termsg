import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { deriveSafeStorageKey } from "../../auth/app-import/keychain.ts";
import { encryptCookieV10, fakeSystem } from "../../auth/app-import/fake-system.test-support.ts";
import { readSlackDCookie, slackSessionStore, teamContextFor } from "./session-import.ts";

const TOKEN = "xoxc-1-2-3-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TOKEN2 = "xoxc-9-9-9-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const KEY = deriveSafeStorageKey("termsg-test");
const HOME = "/Users/test";
const SLACK = HOME + "/Library/Application Support/Slack";
const LEVELDB = SLACK + "/Local Storage/leveldb";

function cookiesDb(): Uint8Array {
  const db = new Database(":memory:");
  db.run("CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
  db.query("INSERT INTO cookies VALUES (?, ?, ?)").run(
    ".slack.com",
    "d",
    encryptCookieV10("d-value", KEY),
  );
  const bytes = db.serialize();
  db.close();
  return bytes;
}

const CONFIG = JSON.stringify({
  teams: {
    T1: { id: "T1", name: "Acme", domain: "acme", token: TOKEN },
    T2: { id: "T2", name: "Beta Co", domain: "beta", token: TOKEN2 },
  },
});

function slackSystem() {
  return fakeSystem({
    home: HOME,
    keychain: { "Slack Safe Storage": "termsg-test" },
    dirs: { [SLACK]: ["Local Storage"], [LEVELDB]: ["000005.log"] },
    files: { [LEVELDB + "/000005.log"]: CONFIG, [SLACK + "/Network/Cookies"]: cookiesDb() },
  });
}

describe("teamContextFor", () => {
  test("reads the domain and name recorded before the token", () => {
    expect(teamContextFor(CONFIG, TOKEN)).toEqual({ teamDomain: "acme", teamName: "Acme" });
  });
});

describe("slackSessionStore", () => {
  test("finds a candidate per workspace in the Slack app store", () => {
    const found = slackSessionStore(slackSystem());
    expect(found?.store.label).toBe("Slack 앱");
    expect(found?.candidates.map((c) => c.sessionToken)).toEqual([TOKEN, TOKEN2]);
    expect(found?.candidates[0]?.teamDomain).toBe("acme");
  });

  test("returns undefined when no store holds a token", () => {
    const sys = fakeSystem({
      home: HOME,
      dirs: { [SLACK]: ["Local Storage"], [LEVELDB]: ["000005.log"] },
      files: { [LEVELDB + "/000005.log"]: "no tokens here" },
    });
    expect(slackSessionStore(sys)).toBeUndefined();
  });
});

describe("readSlackDCookie", () => {
  test("decrypts the d cookie of slack.com from the store", () => {
    const sys = slackSystem();
    const found = slackSessionStore(sys);
    expect(found).toBeDefined();
    if (found === undefined) return;
    expect(readSlackDCookie(sys, found.store, KEY)).toBe("d-value");
  });
});
