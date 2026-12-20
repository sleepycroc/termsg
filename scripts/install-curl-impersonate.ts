/**
 * Installs and verifies the pinned libcurl-impersonate for this machine into termsg's config
 * directory, the way a web login does on first use. CI runs it before `bun run check` with a
 * temporary `XDG_CONFIG_HOME`, and the tests that need the real library load it from there:
 *
 *   XDG_CONFIG_HOME=<dir> bun scripts/install-curl-impersonate.ts
 */
import { homedir } from "node:os";
import { defaultConfigDir } from "../src/config/file.ts";
import { installedLibrary } from "../src/services/instagram/chrome/install.ts";
import { CURL_IMPERSONATE } from "../src/services/instagram/chrome/pins.ts";
import { detectTriple } from "../src/services/instagram/chrome/platform.ts";

const triple = await detectTriple();
const path = await installedLibrary({
  configDir: defaultConfigDir(process.env, homedir()),
  pins: CURL_IMPERSONATE,
  triple,
});
console.log(`curl-impersonate v${CURL_IMPERSONATE.version} (${triple}) verified at ${path}`);
