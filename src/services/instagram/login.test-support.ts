import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fakeBrowser,
  type FakeBrowser,
  type FakeCookie,
} from "../../auth/cookie-login.test-support.ts";
import { NO_STEPS } from "../../config/fixtures.test-support.ts";
import type { Credentials, LoginContext, LoginStep } from "../../core/adapter.ts";
import type { WebFetch } from "./chrome/net.ts";
import { fakePage, type FakePageScript } from "./fake-page.test-support.ts";
import { browserLogin, INSTAGRAM_LOGIN } from "./login.ts";
import { slidePage } from "./web/slide-fixtures.test-support.ts";

export const LOGIN = INSTAGRAM_LOGIN.url;
export const INBOX = "https://www.instagram.com/direct/inbox/";
export const HOME = "https://www.instagram.com/";
export const TOKENS = { dtsg: "dtsg-qa", lsd: "lsd-qa" };
export const ig = (name: string, value: string): FakeCookie => ({
  name,
  value,
  domain: ".instagram.com",
});
export const SESSION = [
  ig("sessionid", "111%3Aabc"),
  ig("csrftoken", "csrf-1"),
  ig("ds_user_id", "111"),
];
export const DEVICE = {
  mid: "mid-1",
  ig_did: "did-1",
  datr: "datr-1",
  shbid: '"123\\054111"',
  shbts: '"456\\054111"',
  rur: '"CLN\\054111\\054789:01f"',
};
export const COOKIES = [
  ...SESSION,
  ...Object.entries(DEVICE).map(([name, value]) => ig(name, value)),
  ig("wd", "800x600"),
  { name: "datr", value: "facebook-datr", domain: ".facebook.com" },
];

/** A main-frame navigation the page reports on a tick, or a child frame's with `parentId`. */
export type Navigation = string | { readonly url: string; readonly parentId: string } | undefined;

export interface Scenario {
  readonly navigations: readonly Navigation[];
  readonly replies?: readonly Response[];
  readonly previous?: Credentials;
  /** The inbox page the login browser shows; the logged-in document with its viewer by default. */
  readonly page?: Partial<FakePageScript>;
  /**
   * What each `Storage.getCookies` answers, call by call (one call per tick once the login page is
   * open); the last answer repeats. `COOKIES` on every call by default.
   */
  readonly cookies?: readonly (readonly FakeCookie[])[];
  /**
   * The Chrome switch on, through this stand-in; `"default"` leaves `webFetch` out, so the
   * production default runs. A Bun `fetch` stand-in answering `replies` otherwise.
   */
  readonly webFetch?: WebFetch | "default";
  /** What `Browser.getVersion` reports. */
  readonly browserUserAgent?: string;
}

const BROWSER = "/Applications/Fake.app/Contents/MacOS/Fake";
let browser: FakeBrowser | undefined;
let stateDir = "";

export async function stopLogin(): Promise<void> {
  await browser?.stop();
  browser = undefined;
  if (stateDir !== "") await rm(stateDir, { recursive: true, force: true });
  stateDir = "";
}

/**
 * Runs the login in a fake browser holding `COOKIES`. Tick `n` reports `navigations[n]`; a tick
 * past the script fails the login, so a login that would wait forever fails instead. It resolves
 * with the outcome either way.
 */
export async function runLogin(scenario: Scenario) {
  await browser?.stop();
  const fake = fakeBrowser({
    cookies: scenario.cookies ?? [COOKIES],
    ...(scenario.browserUserAgent === undefined ? {} : { userAgent: scenario.browserUserAgent }),
  });
  browser = fake;
  stateDir ||= await mkdtemp(join(tmpdir(), "termsg-ig-login-"));
  const page = fakePage({
    documents: { [INBOX]: { html: slidePage({ tokens: TOKENS, viewer: true }) } },
    ...scenario.page,
  });
  const fetched: Request[] = [];
  const shown: LoginStep[] = [];
  const logs: string[] = [];
  const replies = [...(scenario.replies ?? [])];
  let ticks = 0;
  const method = browserLogin({
    ...INSTAGRAM_LOGIN,
    launch: fake.launch,
    page: page.wrap,
    async tick() {
      if (ticks >= scenario.navigations.length) throw new Error("the login never finished");
      page.tick();
      const navigation = scenario.navigations[ticks];
      ticks += 1;
      if (navigation === undefined) return;
      const frame =
        typeof navigation === "string"
          ? { id: "main", url: navigation }
          : { id: "child", ...navigation };
      // A main-frame navigation also changes the target's URL, which `done` sees as `state.url`.
      if (typeof navigation === "string") fake.targetUrl(navigation);
      fake.pageEvent("Page.frameNavigated", { frame });
    },
    ...(scenario.webFetch === "default"
      ? {}
      : {
          webFetch: scenario.webFetch ?? {
            kind: "bun",
            async fetch(request: Request) {
              fetched.push(request);
              return replies.shift() ?? new Response("inbox", { status: 200 });
            },
          },
        }),
  });
  const ctx: LoginContext = {
    ...NO_STEPS,
    credentials: {},
    stateDir,
    oauth: {},
    log: (line) => logs.push(line),
    saveCredentials: async () => {},
    signal: new AbortController().signal,
    browserPath: BROWSER,
    openUrl: async () => {},
    waiting: () => {},
    show: (step) => shown.push(step),
    ...(scenario.previous === undefined ? {} : { previous: scenario.previous }),
  };
  const outcome = await method.run(ctx).then(
    (filled) => ({ filled, error: undefined }),
    (error: unknown) => ({ filled: undefined, error }),
  );
  return { fake, page, fetched, shown, logs, ticks, ...outcome };
}

/** `filled` when the login succeeded; the test fails with the login's error otherwise. */
export function filledOf(run: Awaited<ReturnType<typeof runLogin>>): Credentials {
  if (run.filled === undefined) throw run.error;
  return run.filled;
}
