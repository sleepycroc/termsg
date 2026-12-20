import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { AdapterError } from "../core/errors.ts";
import { Cdp, isRecord, openSocket, type CdpParams, type CdpSession } from "./cdp.ts";
import { browserName } from "./cookie-login-browser.ts";
import {
  endLeftovers,
  endpoint,
  LAUNCH_TIMEOUT_MS,
  removeStaleProfiles,
} from "./cookie-login-profile.ts";

/**
 * A cookie login: a Chromium-family browser on a fresh temporary profile opens the login page, and
 * termsg reads the session over the Chrome DevTools Protocol once the owner has logged in. The
 * owner's own profile is never used, and the browser and its profile are gone before this settles.
 */
export interface BrowserProcess {
  readonly exited: Promise<unknown>;
  kill(signal: "SIGTERM" | "SIGKILL"): void;
}

/** A cookie as `Storage.getCookies` reports it. */
export interface Cookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path?: string;
}

/** A cookie for `Storage.setCookies` (`Network.CookieParam`: a `url` or a `domain`). */
export interface CookieParam {
  readonly name: string;
  readonly value: string;
  readonly url?: string;
  readonly domain?: string;
  readonly path?: string;
  readonly secure?: boolean;
  readonly httpOnly?: boolean;
  /** Seconds since the epoch; a session cookie without it. */
  readonly expires?: number;
}

/** What `done` sees on every tick: the login page's URL and every cookie of the browser. */
export interface LoginState {
  readonly url: string;
  readonly cookies: readonly Cookie[];
}

export interface CookieLoginOptions<T> {
  /** The browser executable, from `findBrowser`. */
  readonly browser: string;
  readonly url: string;
  /**
   * A directory owned by termsg for the temporary profiles, e.g. `<stateDir>/login-profiles`. Each
   * login first removes the profiles in it that no browser uses any more (termsg killed mid-login).
   */
  readonly profiles: string;
  readonly signal: AbortSignal;
  /** Told once the browser was started. */
  waiting(): void;
  /** Run in the login page before any of its documents (`Page.addScriptToEvaluateOnNewDocument`). */
  readonly initScripts?: readonly string[];
  /** Set in the fresh profile before the login page opens. */
  readonly preloadCookies?: readonly CookieParam[];
  /** Called with the browser's own UA (`Browser.getVersion`) right after launch, before any page. */
  onBrowser?(userAgent: string): Promise<void> | void;
  /** Called with the login page's session before it loads the URL (enable domains, listen). */
  onPage?(session: CdpSession): Promise<void> | void;
  /** Checked every tick; the login ends with the first value that is not `undefined`. */
  done(state: LoginState, session: CdpSession): Promise<T | undefined>;
  /** Resolves when the next check is due (default every second) or the signal aborts. */
  readonly tick?: (signal: AbortSignal) => Promise<void>;
  readonly launch?: (command: readonly string[]) => BrowserProcess;
  readonly launchTimeoutMs?: number;
  readonly closeTimeoutMs?: number;
}

export interface CookieLoginResult<T> {
  readonly value: T;
  /** The browser's own User-Agent (`Browser.getVersion`). */
  readonly userAgent: string;
}

export const CANCELLED_TEXT = "로그인을 취소했어요";
const CLOSE_TIMEOUT_MS = 5_000;
const PORT_POLL_MS = 100;
const TICK_MS = 1_000;
/** Ticks to wait for the browser's own window before opening the login page anyway. */
const READY_TICKS = 30;

function spawnBrowser(command: readonly string[]): BrowserProcess {
  const proc = Bun.spawn([...command], { stdio: ["ignore", "ignore", "ignore"] });
  return { exited: proc.exited, kill: (signal) => proc.kill(signal) };
}

/** For tests and QA only: the real browser with `--headless=new`, so no window opens or takes focus. */
export const headlessLaunch = (command: readonly string[]): BrowserProcess =>
  spawnBrowser([...command, "--headless=new"]);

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
    url: (targetId: string) => pages.get(targetId) ?? "",
    onEvent(method: string, params: CdpParams) {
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

function cookiesOf(result: unknown): readonly Cookie[] {
  const cookies = isRecord(result) && Array.isArray(result["cookies"]) ? result["cookies"] : [];
  return cookies.flatMap((cookie: unknown): Cookie[] => {
    if (!isRecord(cookie)) return [];
    const { name, value, domain, path } = cookie;
    if (typeof name !== "string" || typeof value !== "string" || typeof domain !== "string") {
      return [];
    }
    return [{ name, value, domain, ...(typeof path === "string" ? { path } : {}) }];
  });
}

/** The values of `names` among the cookies of `domain` or its subdomains, once all are set. */
export function cookiesNamed(
  cookies: readonly Cookie[],
  domain: string,
  names: readonly string[],
): Record<string, string> | undefined {
  const found = new Map<string, string>();
  for (const { name, value, domain: host } of cookies) {
    const bare = host.replace(/^\./, "");
    if (value !== "" && (bare === domain || bare.endsWith(`.${domain}`))) found.set(name, value);
  }
  return names.every((name) => found.has(name))
    ? Object.fromEntries(names.map((name) => [name, found.get(name) ?? ""]))
    : undefined;
}

const stringOf = (result: unknown, key: string): string =>
  isRecord(result) && typeof result[key] === "string" ? result[key] : "";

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

/** Opens `url` in the browser and resolves with what `done` returned and the browser's UA. */
export async function cookieLogin<T>(
  options: CookieLoginOptions<T>,
): Promise<CookieLoginResult<T>> {
  const { signal } = options;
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
  const race = <R>(promise: Promise<R>) => Promise.race([promise, ended.promise]);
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
    const browser = new Cdp(ws, (method, params) => pages.onEvent(method, params));
    cdp = browser;
    await race(browser.call("Target.setDiscoverTargets", { discover: true }));
    const userAgent = stringOf(await race(browser.call("Browser.getVersion")), "userAgent");
    await race(Promise.resolve(options.onBrowser?.(userAgent)));
    // A browser may hold a command-line URL behind its first-run window and close a page opened
    // there (Aside does both), so the login page opens once the browser's own window is up.
    const tick = options.tick ?? defaultTick;
    for (let waited = 0; waited < READY_TICKS && !pages.ready(); waited++) await race(tick(signal));
    const cookies = options.preloadCookies ?? [];
    if (cookies.length > 0) await race(browser.call("Storage.setCookies", { cookies }));
    const target = await race(browser.call("Target.createTarget", { url: "about:blank" }));
    const targetId = stringOf(target, "targetId");
    const attached = await race(browser.call("Target.attachToTarget", { targetId, flatten: true }));
    const session = browser.session(stringOf(attached, "sessionId"));
    for (const source of options.initScripts ?? []) {
      await race(session.call("Page.addScriptToEvaluateOnNewDocument", { source }));
    }
    await race(Promise.resolve(options.onPage?.(session)));
    await race(session.call("Page.navigate", { url: options.url }));
    for (;;) {
      await race(tick(signal));
      const read = browser.call("Storage.getCookies").catch((error: unknown) => {
        throw new AdapterError("unavailable", "브라우저에서 쿠키를 읽지 못했어요", {
          cause: error,
        });
      });
      const state = { cookies: cookiesOf(await race(read)), url: pages.url(targetId) };
      const value = await race(options.done(state, session));
      if (value !== undefined) return { value, userAgent };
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
