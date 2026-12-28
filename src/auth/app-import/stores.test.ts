import { describe, expect, test } from "bun:test";
import { browserStores, discordStores, slackStores } from "./stores.ts";
import { fakeSystem } from "./fake-system.test-support.ts";

const HOME = "/Users/test";
const SUPPORT = HOME + "/Library/Application Support";

describe("slackStores", () => {
  test("is empty off macOS", () => {
    expect(slackStores(fakeSystem({ platform: "linux" }))).toEqual([]);
  });

  test("lists the Slack app with its leveldb and cookies when present", () => {
    const slack = SUPPORT + "/Slack";
    const sys = fakeSystem({
      home: HOME,
      dirs: { [slack]: ["Local Storage"], [slack + "/Local Storage/leveldb"]: ["000001.log"] },
      files: { [slack + "/Local Storage/leveldb"]: "", [slack + "/Network/Cookies"]: "db" },
    });
    const stores = slackStores(sys);
    expect(stores[0]?.label).toBe("Slack 앱");
    expect(stores[0]?.keychainService).toBe("Slack Safe Storage");
    expect(stores[0]?.leveldbDirs).toEqual([slack + "/Local Storage/leveldb"]);
    expect(stores[0]?.cookiesDbPath).toBe(slack + "/Network/Cookies");
  });
});

describe("browserStores", () => {
  test("lists each Chromium profile that holds leveldb with its cookies", () => {
    const chrome = SUPPORT + "/Google/Chrome";
    const def = chrome + "/Default";
    const sys = fakeSystem({
      home: HOME,
      dirs: {
        [chrome]: ["Default", "Profile 1", "System Profile"],
        [def + "/Local Storage/leveldb"]: ["000001.log"],
      },
      files: { [def + "/Local Storage/leveldb"]: "", [def + "/Cookies"]: "db" },
    });
    const stores = browserStores(sys);
    expect(stores).toHaveLength(1);
    expect(stores[0]?.label).toBe("Google Chrome");
    expect(stores[0]?.keychainService).toBe("Chrome Safe Storage");
    expect(stores[0]?.cookiesDbPath).toBe(def + "/Cookies");
  });
});

describe("discordStores", () => {
  test("lists the Discord app leveldb and has no cookie database", () => {
    const leveldb = SUPPORT + "/Discord/Local Storage/leveldb";
    const sys = fakeSystem({
      home: HOME,
      dirs: { [leveldb]: ["000001.log"] },
      files: { [leveldb]: "" },
    });
    const stores = discordStores(sys);
    expect(stores[0]?.label).toBe("Discord 앱");
    expect(stores[0]?.keychainService).toBe("Discord Safe Storage");
    expect(stores[0]?.cookiesDbPath).toBeUndefined();
  });
});
