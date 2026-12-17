import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { AdapterError } from "../core/errors.ts";

/**
 * A cookie login: a Chromium-family browser on a fresh temporary profile opens the login page, and
 * termsg reads the session cookies over the Chrome DevTools Protocol once the owner has logged in.
 * The owner's own profile is never used, and the browser and its profile are gone before this
 * settles.
 */
export interface BrowserProcess {
  readonly exited: Promise<unknown>;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
}

export interface CookieLoginOptions {
  /** The browser executable, from `findBrowser`. */
  readonly browser: string;
  readonly url: string;
  /** Cookies of this domain or its subdomains count. */
  readonly domain: string;
  readonly names: readonly string[];
  readonly signal: AbortSignal;
  /** Told once the browser was started. */
  waiting(): void;
  /** Resolves when the next cookie check is due (default every second) or the signal aborts. */
  readonly tick?: (signal: AbortSignal) => Promise<void>;
  readonly launch?: (command: readonly string[]) => BrowserProcess;
  readonly launchTimeoutMs?: number;
  readonly closeTimeoutMs?: number;
}

export const CANCELLED_TEXT = "로그인을 취소했어요";
const LAUNCH_TIMEOUT_MS = 10_000;
const CLOSE_TIMEOUT_MS = 5_000;
const PORT_POLL_MS = 100;
const TICK_MS = 1_000;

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

function spawnBrowser(command: readonly string[]): BrowserProcess {
  const proc = Bun.spawn([...command], { stdio: ["ignore", "ignore", "ignore"] });
  return { exited: proc.exited, kill: (signal) => proc.kill(signal) };
}

/**
 * Follows the page targets and calls `closed` once the last web page is gone. Only http(s) pages
 * count: a browser's own pages (Aside's onboarding) come and go before the login page opens.
 */
function webPages(closed: () => void) {
  const pages = new Map<string, boolean>();
  let seen = false;
  return (method: string, params: Readonly<Record<string, unknown>>) => {
    const info = isRecord(params["targetInfo"]) ? params["targetInfo"] : {};
    if (
      (method === "Target.targetCreated" || method === "Target.targetInfoChanged") &&
      info["type"] === "page"
    ) {
      const web = /^https?:/.test(String(info["url"]));
      pages.set(String(info["targetId"]), web);
      seen ||= web;
    } else if (method === "Target.targetDestroyed" && pages.delete(String(params["targetId"]))) {
      if (seen && ![...pages.values()].includes(true)) closed();
    }
  };
}

const defaultTick = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, TICK_MS);
    const stop = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", stop, { once: true });
  });

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The browser websocket from `DevToolsActivePort` (port, then path), once it is complete. */
async function endpoint(profile: string): Promise<string | undefined> {
  const text = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
  const [port = "", path = ""] = text.split("\n");
  return /^\d+$/.test(port) && path.startsWith("/") ? `ws://127.0.0.1:${port}${path}` : undefined;
}

class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, PromiseWithResolvers<unknown>>();

  constructor(
    private readonly ws: WebSocket,
    onEvent: (method: string, params: Readonly<Record<string, unknown>>) => void,
  ) {
    ws.addEventListener("message", (event) => {
      const message: unknown = JSON.parse(String(event.data));
      if (!isRecord(message)) return;
      const { id, method, params, result, error } = message;
      const call = typeof id === "number" ? this.pending.get(id) : undefined;
      if (call !== undefined && typeof id === "number") {
        this.pending.delete(id);
        if (error === undefined) call.resolve(result);
        else call.reject(new Error(`CDP ${JSON.stringify(error)}`));
      } else if (typeof method === "string") {
        onEvent(method, isRecord(params) ? params : {});
      }
    });
  }

  call(method: string, params: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    const id = this.nextId++;
    const call = Promise.withResolvers<unknown>();
    this.pending.set(id, call);
    this.ws.send(JSON.stringify({ id, method, params }));
    return call.promise;
  }

  close(): void {
    this.ws.close();
  }
}

function openSocket(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error("the DevTools socket failed")), {
      once: true,
    });
  });
}

function pick(result: unknown, domain: string, names: readonly string[]) {
  const cookies = isRecord(result) && Array.isArray(result["cookies"]) ? result["cookies"] : [];
  const found = new Map<string, string>();
  for (const cookie of cookies) {
    if (!isRecord(cookie)) continue;
    const { name, value, domain: host } = cookie;
    if (typeof name !== "string" || typeof value !== "string" || typeof host !== "string") continue;
    const bare = host.replace(/^\./, "");
    if (value !== "" && (bare === domain || bare.endsWith(`.${domain}`))) found.set(name, value);
  }
  return names.every((name) => found.has(name))
    ? Object.fromEntries(names.map((name) => [name, found.get(name) ?? ""]))
    : undefined;
}

/** Closes the browser (`Browser.close`, else SIGTERM), kills it after the timeout, awaits its exit. */
async function shutDown(proc: BrowserProcess, cdp: Cdp | undefined, timeoutMs: number) {
  if (cdp === undefined) proc.kill("SIGTERM");
  else cdp.call("Browser.close").catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => (timer = setTimeout(resolve, timeoutMs, "late")));
  if ((await Promise.race([proc.exited, late])) === "late") proc.kill("SIGKILL");
  clearTimeout(timer);
  await proc.exited;
  cdp?.close();
}

/** Opens `url` in the browser and returns the cookies `names` once all are set for `domain`. */
export async function cookieLogin(options: CookieLoginOptions): Promise<Record<string, string>> {
  const { signal, domain, names } = options;
  signal.throwIfAborted();
  const notOpened = new AdapterError(
    "unavailable",
    `${browserName(options.browser)}가 임시 프로필로 열리지 않았어요`,
  );
  const profile = await mkdtemp(join(tmpdir(), "termsg-browser-"));
  // Rejects once the login cannot finish: abort, the browser gone, no window left, or no start.
  const ended = Promise.withResolvers<never>();
  ended.promise.catch(() => undefined);
  const race = <T>(promise: Promise<T>) => Promise.race([promise, ended.promise]);
  let opened = false;
  const onAbort = () => ended.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  const launchTimer = setTimeout(
    () => ended.reject(notOpened),
    options.launchTimeoutMs ?? LAUNCH_TIMEOUT_MS,
  );
  let proc: BrowserProcess | undefined;
  let cdp: Cdp | undefined;
  try {
    const command = [options.browser, `--user-data-dir=${profile}`, "--remote-debugging-port=0"];
    try {
      proc = (options.launch ?? spawnBrowser)([
        ...command,
        "--no-first-run",
        "--no-default-browser-check",
        options.url,
      ]);
    } catch (error) {
      throw new AdapterError("unavailable", notOpened.message, { cause: error });
    }
    void proc.exited.then(() =>
      ended.reject(opened ? new AdapterError("auth", CANCELLED_TEXT) : notOpened),
    );
    options.waiting();
    let url = await race(endpoint(profile));
    while (url === undefined) {
      await race(Bun.sleep(PORT_POLL_MS));
      url = await race(endpoint(profile));
    }
    opened = true;
    clearTimeout(launchTimer);
    const cancel = () => ended.reject(new AdapterError("auth", CANCELLED_TEXT));
    const ws = await race(openSocket(url));
    ws.addEventListener("close", cancel);
    cdp = new Cdp(ws, webPages(cancel));
    await race(cdp.call("Target.setDiscoverTargets", { discover: true }));
    for (;;) {
      await race((options.tick ?? defaultTick)(signal));
      const found = pick(await race(cdp.call("Storage.getCookies")), domain, names);
      if (found !== undefined) return found;
    }
  } finally {
    clearTimeout(launchTimer);
    signal.removeEventListener("abort", onAbort);
    if (proc !== undefined) await shutDown(proc, cdp, options.closeTimeoutMs ?? CLOSE_TIMEOUT_MS);
    await rm(profile, { recursive: true, force: true });
  }
}
