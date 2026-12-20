import { join } from "node:path";
import type { CdpSession } from "../../auth/cdp.ts";
import { findBrowser } from "../../auth/cookie-login-browser.ts";
import {
  cookieLogin,
  cookiesNamed,
  type CookieLoginOptions,
  type LoginState,
} from "../../auth/cookie-login.ts";
import type { Credentials, LoginContext, LoginMethod } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { CHROME_WEB_FETCH, webClient, type WebFetch } from "./chrome/net.ts";
import { chromeTarget } from "./chrome/target.ts";
import { deviceCookiesOf, preloadCookies } from "./device.ts";
import { inboxCapture, mainFrame } from "./login-capture.ts";
import { browserEnvelope, MAX_POST_DATA } from "./login-envelope.ts";
import { browserHeaderValues } from "./login-headers.ts";
import { CHALLENGE_TEXT, checkInbox } from "./login-check.ts";
import {
  BROWSER_INFO_TEXT,
  DECLINE_COOKIES_SCRIPT,
  isLoggedInUrl,
  liveUserAgent,
  readClientHints,
  requestDesktopLayout,
  watchNavigations,
} from "./login-page.ts";
import type { ClientHints } from "./web/browser-headers.ts";

/** Where the browser login goes; tests and QA point it at a mock site on 127.0.0.1. */
export type InstagramLogin = Pick<CookieLoginOptions<unknown>, "url"> & {
  readonly domain: string;
  /**
   * The switch of #88: the Chrome helper (the default), which also runs the login's preflight
   * before the login page opens, or Bun `fetch`.
   */
  readonly webFetch?: WebFetch;
  /** Tests only: stands in for the login page's document calls on its CDP session. */
  readonly page?: (session: CdpSession) => CdpSession;
} & Partial<Pick<CookieLoginOptions<unknown>, "launch" | "tick">>;

export const INSTAGRAM_LOGIN: InstagramLogin = {
  url: "https://www.instagram.com/accounts/login/",
  domain: "instagram.com",
};

export const SESSION_COOKIES = ["sessionid", "csrftoken", "ds_user_id"];

/**
 * Follows the login page and decides when the login is done: on a logged-in page with the three
 * session cookies, once the inbox opens with them and the browser has read the inbox page. The
 * inbox is checked once per login, and again only after a challenge it sent the page to has led
 * back to a logged-in page.
 */
function loginWatch(login: InstagramLogin, ctx: LoginContext) {
  let url = "";
  let checkDue = true;
  let inChallenge = false;
  let userAgent = ctx.userAgent;
  let hints: ClientHints | undefined;
  const web = login.webFetch ?? CHROME_WEB_FETCH;
  let capture: ReturnType<typeof inboxCapture> | undefined;
  let browser: ReturnType<typeof browserEnvelope> | undefined;
  let sentValues: ReturnType<typeof browserHeaderValues> | undefined;
  let filled: Credentials | undefined;
  const loginOrigin = new URL(login.url).origin;
  /**
   * The client hints and page traits, read once per login on the first tick whose page is HTTPS on
   * the login's origin (about:blank has no `userAgentData`), and again on later ticks until they
   * come (#97 R3, R8): a read that fails, or whose CDP call is rejected (the page navigating away
   * mid-read), leaves them unread for the next tick. The inbox check needs them: without them by
   * then, the login fails.
   */
  const readHints = async (state: LoginState, session: CdpSession) => {
    if (hints !== undefined || !URL.canParse(state.url)) return;
    const page = new URL(state.url);
    if (page.protocol !== "https:" || page.origin !== loginOrigin) return;
    hints = await readClientHints(session).catch(() => undefined);
  };

  const challenge = async (session: CdpSession, target: string | undefined): Promise<undefined> => {
    inChallenge = true;
    ctx.show({ kind: "text", text: CHALLENGE_TEXT });
    if (target !== undefined) await session.call("Page.navigate", { url: target });
    return undefined;
  };
  const liveHints = () => {
    if (hints === undefined) throw new AdapterError("unavailable", BROWSER_INFO_TEXT);
    return hints;
  };
  const captured = async (
    state: LoginState,
    session: CdpSession,
  ): Promise<Credentials | undefined> => {
    capture ??= inboxCapture(session, {
      inboxUrl: new URL("/direct/inbox/", login.url).href,
      domain: login.domain,
      now: Date.now,
      randomId: () => crypto.randomUUID(),
      browser: { match: (loaderId, page) => browser?.match(loaderId, page) ?? {} },
      hints: liveHints,
      sent: { of: (loaderId) => sentValues?.of(loaderId)?.values },
    });
    const step = await capture.step(state);
    if (step.kind === "wait") return undefined;
    capture.stop();
    capture = undefined;
    if (step.kind === "challenge") return challenge(session, undefined);
    browser?.stop();
    sentValues?.stop();
    const device = deviceCookiesOf(state.cookies, login.domain);
    const deviceField =
      Object.keys(device).length === 0 ? {} : { deviceCookies: JSON.stringify(device) };
    return { ...filled, ...deviceField, ...step.fields };
  };

  return {
    /**
     * The preflight, right after launch and before any page opens: the browser's Chrome major has
     * a target, the library is installed and verified, and the helper runs with its shim built.
     * So a refusal or a failed download shows before the owner types a password.
     */
    async onBrowser(browserUserAgent: string) {
      if (web.kind !== "chrome") return;
      chromeTarget(browserUserAgent);
      await web.open(ctx.network).ready();
    },
    async onPage(session: CdpSession) {
      await watchNavigations(session, (next) => {
        url = next;
        if (inChallenge && isLoggedInUrl(next, login.url)) {
          inChallenge = false;
          checkDue = true;
        }
      });
      await requestDesktopLayout(session);
      // From the first page on, so the capture can compare the inbox page's own GraphQL
      // __dyn/__csr with ours even when the browser opened the inbox itself; it only listens.
      const graphqlUrl = new URL("/api/graphql", login.url);
      browser = browserEnvelope(session, graphqlUrl);
      sentValues = browserHeaderValues(session, graphqlUrl);
      await session.call("Network.enable", { maxPostDataSize: MAX_POST_DATA });
      userAgent = (await liveUserAgent(session)) ?? userAgent;
    },
    async done(state: LoginState, session: CdpSession): Promise<Credentials | undefined> {
      if (capture !== undefined) return captured(state, session);
      await readHints(state, session);
      const named = cookiesNamed(state.cookies, login.domain, SESSION_COOKIES);
      if (!checkDue || named === undefined || !isLoggedInUrl(url, login.url)) {
        return undefined;
      }
      checkDue = false;
      const current = await mainFrame(session);
      const check = await checkInbox({
        loginUrl: login.url,
        domain: login.domain,
        cookies: state.cookies,
        userAgent,
        hints: liveHints(),
        values: sentValues?.of(current.loaderId)?.values,
        fetch: webClient(web, ctx.network, userAgent).fetch,
        signal: ctx.signal,
      });
      if (check.kind === "challenge") return challenge(session, check.url);
      filled = named;
      return captured(state, session);
    },
  };
}

export function browserLogin(login: InstagramLogin): LoginMethod {
  return {
    id: "browser",
    label: "브라우저",
    fills: [
      ...SESSION_COOKIES,
      "deviceCookies",
      "userAgent",
      "pageConfig",
      "cookieJar",
      "clientHints",
      "headerValues",
    ],
    skips: [],
    provider: () => undefined,
    available: () => true,
    async run(ctx) {
      const watch = loginWatch(login, ctx);
      const page = login.page ?? ((session: CdpSession) => session);
      const { value, userAgent } = await cookieLogin({
        url: login.url,
        ...(login.launch === undefined ? {} : { launch: login.launch }),
        ...(login.tick === undefined ? {} : { tick: login.tick }),
        browser: findBrowser(ctx.browserPath),
        profiles: join(ctx.stateDir, "login-profiles"),
        signal: ctx.signal,
        waiting: () => ctx.waiting(),
        initScripts: [DECLINE_COOKIES_SCRIPT],
        preloadCookies: preloadCookies(ctx.previous, login),
        onBrowser: (browserUserAgent) => watch.onBrowser(browserUserAgent),
        onPage: (session) => watch.onPage(page(session)),
        done: (state, session) => watch.done(state, page(session)),
      });
      return userAgent === "" ? value : { ...value, userAgent };
    },
  };
}
