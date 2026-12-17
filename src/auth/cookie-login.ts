import { mkdir, mkdtemp, readdir, readFile, readlink, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { AdapterError } from "../core/errors.ts";
import { browserName } from "./cookie-login-browser.ts";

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
  /**
   * A directory owned by termsg for the temporary profiles, e.g. `<stateDir>/login-profiles`. Each
   * login first removes the profiles in it that no browser uses any more (termsg killed mid-login).
   */
  readonly profiles: string;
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
/** Ticks to wait for the browser's own window before opening the login page anyway. */
const READY_TICKS = 30;

function spawnBrowser(command: readonly string[]): BrowserProcess {
  const proc = Bun.spawn([...command], { stdio: ["ignore", "ignore", "ignore"] });
  return { exited: proc.exited, kill: (signal) => proc.kill(signal) };
}

const isWeb = (url: string) => /^https?:/.test(url);

/**
 * Follows the page targets and calls `closed` once the last web page is gone. Only http(s) pages
 * count: a browser's own pages (Aside's onboarding) come and go around the login page.
 */
function pageTracker(closed: () => void) {
  const pages = new Map<string, string>();
  let seen = false;
  return {
    /** A page of the browser's own window is open, not only an extension's first-run page. */
    ready: () => [...pages.values()].some((url) => !url.startsWith("chrome-extension:")),
    onEvent(method: string, params: Readonly<Record<string, unknown>>) {
      const info = isRecord(params["targetInfo"]) ? params["targetInfo"] : {};
      if (
        (method === "Target.targetCreated" || method === "Target.targetInfoChanged") &&
        info["type"] === "page"
      ) {
        const url = String(info["url"]);
        pages.set(String(info["targetId"]), url);
        seen ||= isWeb(url);
      } else if (method === "Target.targetDestroyed" && pages.delete(String(params["targetId"]))) {
        if (seen && ![...pages.values()].some(isWeb)) closed();
      }
    },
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

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Whether a browser may still use `profile`: Chromium's `SingletonLock` links to `<host>-<pid>` of
 * the browser holding it; a profile without one counts while a launch could still be starting.
 */
async function inUse(profile: string): Promise<boolean> {
  const lock = await readlink(join(profile, "SingletonLock")).catch(() => undefined);
  if (lock !== undefined) return isRunning(Number(/-(\d+)$/.exec(lock)?.[1] ?? "0"));
  const made = await stat(profile).catch(() => undefined);
  return made !== undefined && Date.now() - made.mtimeMs < LAUNCH_TIMEOUT_MS;
}

async function removeStaleProfiles(parent: string): Promise<void> {
  for (const name of await readdir(parent)) {
    const profile = join(parent, name);
    if (await inUse(profile)) continue;
    await endLeftovers(profile);
    await rm(profile, { recursive: true, force: true });
  }
}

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

/**
 * Ends the processes still naming `profile` once the browser is gone; the random profile path
 * matches only what this login started (Aside's crash handler outlives the browser by seconds).
 */
async function endLeftovers(profile: string): Promise<void> {
  const pkill = Bun.which("pkill");
  if (pkill === null) return;
  const pattern = `${profile.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/| |$)`;
  await Bun.spawn([pkill, "-KILL", "-f", pattern], { stdio: ["ignore", "ignore", "ignore"] })
    .exited;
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
  await mkdir(options.profiles, { recursive: true, mode: 0o700 });
  await removeStaleProfiles(options.profiles);
  const profile = await mkdtemp(join(options.profiles, "profile-"));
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
        "about:blank",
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
    const pages = pageTracker(cancel);
    cdp = new Cdp(ws, (method, params) => pages.onEvent(method, params));
    await race(cdp.call("Target.setDiscoverTargets", { discover: true }));
    // A browser may hold a command-line URL behind its first-run window and close a page opened
    // there (Aside does both), so the login page opens once the browser's own window is up.
    const tick = options.tick ?? defaultTick;
    for (let waited = 0; waited < READY_TICKS && !pages.ready(); waited++) await race(tick(signal));
    await race(cdp.call("Target.createTarget", { url: options.url }));
    for (;;) {
      await race(tick(signal));
      const cookies = cdp.call("Storage.getCookies").catch((error: unknown) => {
        throw new AdapterError("unavailable", "브라우저에서 쿠키를 읽지 못했어요", {
          cause: error,
        });
      });
      const found = pick(await race(cookies), domain, names);
      if (found !== undefined) return found;
    }
  } finally {
    clearTimeout(launchTimer);
    signal.removeEventListener("abort", onAbort);
    if (proc !== undefined) {
      await shutDown(proc, cdp, options.closeTimeoutMs ?? CLOSE_TIMEOUT_MS);
      await endLeftovers(profile);
    }
    await rm(profile, { recursive: true, force: true });
  }
}
