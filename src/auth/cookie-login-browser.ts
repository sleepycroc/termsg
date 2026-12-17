import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { AdapterError } from "../core/errors.ts";

/** Dia is left out: it does not write `DevToolsActivePort` into a `--user-data-dir` profile. */
const MAC_APPS = [
  "Google Chrome",
  "Chromium",
  "Brave Browser",
  "Microsoft Edge",
  "Arc",
  "Aside",
  "Vivaldi",
];
const LINUX_COMMANDS = [
  "google-chrome",
  "chromium",
  "chromium-browser",
  "brave-browser",
  "microsoft-edge",
];

export interface BrowserSearch {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  exists(path: string): boolean;
  which(command: string): string | null;
}

const systemSearch = (): BrowserSearch => ({
  platform: process.platform,
  home: homedir(),
  exists: existsSync,
  which: (command) => Bun.which(command),
});

/** `config.browserPath` when it is a path, else the first installed Chromium-family browser. */
export function findBrowser(browserPath: unknown, search = systemSearch()): string {
  if (typeof browserPath === "string" && browserPath.trim() !== "") return browserPath.trim();
  const found =
    search.platform === "darwin"
      ? ["/Applications", join(search.home, "Applications")]
          .flatMap((dir) => MAC_APPS.map((app) => `${dir}/${app}.app/Contents/MacOS/${app}`))
          .find((path) => search.exists(path))
      : search.platform === "linux"
        ? LINUX_COMMANDS.map((command) => search.which(command)).find((path) => path !== null)
        : undefined;
  if (found === undefined || found === null) {
    throw new AdapterError(
      "unavailable",
      "크로미움 계열 브라우저를 찾지 못했어요. config.json의 browserPath에 브라우저 실행 파일 경로를 적어 주세요",
    );
  }
  return found;
}

/** `Dia` for `/Applications/Dia.app/Contents/MacOS/Dia`, else the file name. */
export const browserName = (path: string): string =>
  /([^/]+)\.app\/Contents\/MacOS\//.exec(path)?.[1] ?? basename(path);
