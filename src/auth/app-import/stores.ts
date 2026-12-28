import { basename, join } from "node:path";
import type { ImportSystem } from "./system.ts";

/** A signed-in store to read a login from: a desktop app or one browser profile. */
export interface AppStore {
  /** A human label for messages and logs (e.g. "Slack 앱", "Google Chrome"). */
  readonly label: string;
  /** The macOS "Safe Storage" keychain service that holds this store's AES key. */
  readonly keychainService: string;
  /** Existing `Local Storage/leveldb` (and app `storage`) directories to scan. */
  readonly leveldbDirs: readonly string[];
  /** The store's cookie database, when it has one. */
  readonly cookiesDbPath: string | undefined;
}

interface MacBrowser {
  readonly label: string;
  readonly relative: string;
  readonly keychainService: string;
}

/** Chromium-family browsers on macOS and their Application Support subpaths. */
const MAC_BROWSERS: readonly MacBrowser[] = [
  {
    label: "Google Chrome",
    relative: join("Google", "Chrome"),
    keychainService: "Chrome Safe Storage",
  },
  {
    label: "Google Chrome Canary",
    relative: join("Google", "Chrome Canary"),
    keychainService: "Chrome Safe Storage",
  },
  {
    label: "Microsoft Edge",
    relative: "Microsoft Edge",
    keychainService: "Microsoft Edge Safe Storage",
  },
  {
    label: "Brave",
    relative: join("BraveSoftware", "Brave-Browser"),
    keychainService: "Brave Safe Storage",
  },
  { label: "Arc", relative: join("Arc", "User Data"), keychainService: "Arc Safe Storage" },
  { label: "Vivaldi", relative: "Vivaldi", keychainService: "Vivaldi Safe Storage" },
  { label: "Chromium", relative: "Chromium", keychainService: "Chromium Safe Storage" },
];

const appSupport = (sys: ImportSystem): string => join(sys.home, "Library", "Application Support");

const existing = (sys: ImportSystem, paths: readonly string[]): string[] =>
  paths.filter((path) => sys.exists(path));

/** A profile's cookie database: `Network/Cookies` (current) or `Cookies` (older). */
function cookiesIn(sys: ImportSystem, profileDir: string): string | undefined {
  return existing(sys, [join(profileDir, "Network", "Cookies"), join(profileDir, "Cookies")])[0];
}

/** The profile directories of a Chromium base dir: `Default` and `Profile N` that hold LevelDB. */
function browserProfiles(sys: ImportSystem, base: string): string[] {
  return sys
    .listDir(base)
    .filter((name) => name === "Default" || name.startsWith("Profile "))
    .map((name) => join(base, name))
    .filter((dir) => sys.exists(join(dir, "Local Storage", "leveldb")));
}

/** Each Chromium browser profile as a store, desktop browsers only; empty off macOS. */
export function browserStores(sys: ImportSystem): AppStore[] {
  if (sys.platform !== "darwin") return [];
  const stores: AppStore[] = [];
  for (const browser of MAC_BROWSERS) {
    const base = join(appSupport(sys), browser.relative);
    for (const profile of browserProfiles(sys, base)) {
      const name = basename(profile);
      stores.push({
        label: name === "Default" ? browser.label : `${browser.label} (${name})`,
        keychainService: browser.keychainService,
        leveldbDirs: [join(profile, "Local Storage", "leveldb")],
        cookiesDbPath: cookiesIn(sys, profile),
      });
    }
  }
  return stores;
}

/** The Slack desktop app store, then every browser profile; empty off macOS. */
export function slackStores(sys: ImportSystem): AppStore[] {
  if (sys.platform !== "darwin") return [];
  const base = join(appSupport(sys), "Slack");
  const stores: AppStore[] = [];
  if (sys.exists(base)) {
    stores.push({
      label: "Slack 앱",
      keychainService: "Slack Safe Storage",
      leveldbDirs: existing(sys, [join(base, "Local Storage", "leveldb"), join(base, "storage")]),
      cookiesDbPath: cookiesIn(sys, base),
    });
  }
  return [...stores, ...browserStores(sys)];
}

/** The Discord desktop app stores (stable, Canary, PTB), then every browser; empty off macOS. */
export function discordStores(sys: ImportSystem): AppStore[] {
  if (sys.platform !== "darwin") return [];
  const apps: { readonly dir: string; readonly keychainService: string }[] = [
    { dir: "Discord", keychainService: "Discord Safe Storage" },
    { dir: "discordcanary", keychainService: "Discord Canary Safe Storage" },
    { dir: "discordptb", keychainService: "Discord PTB Safe Storage" },
  ];
  const stores: AppStore[] = [];
  for (const app of apps) {
    const base = join(appSupport(sys), app.dir);
    const leveldb = join(base, "Local Storage", "leveldb");
    if (sys.exists(leveldb)) {
      stores.push({
        label: `${app.dir} 앱`,
        keychainService: app.keychainService,
        leveldbDirs: [leveldb],
        cookiesDbPath: undefined,
      });
    }
  }
  return [...stores, ...browserStores(sys)];
}
