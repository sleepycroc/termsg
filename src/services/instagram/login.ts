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
import type { Fetch } from "./api.ts";
import { deviceCookiesOf, preloadCookies } from "./device.ts";
import { CHALLENGE_TEXT, checkInbox } from "./login-check.ts";
import {
  DECLINE_COOKIES_SCRIPT,
  isLoggedInUrl,
  pageUserAgent,
  requestDesktopLayout,
  watchNavigations,
} from "./login-page.ts";

/** Where the browser login goes; tests and QA point it at a mock site on 127.0.0.1. */
export type InstagramLogin = Pick<CookieLoginOptions<unknown>, "url"> & {
  readonly domain: string;
  readonly fetch?: Fetch;
} & Partial<Pick<CookieLoginOptions<unknown>, "launch" | "tick">>;

export const INSTAGRAM_LOGIN: InstagramLogin = {
  url: "https://www.instagram.com/accounts/login/",
  domain: "instagram.com",
};

export const SESSION_COOKIES = ["sessionid", "csrftoken", "ds_user_id"];

/**
 * Follows the login page and decides when the login is done: on a logged-in page with the three
 * session cookies, once the inbox opens with them. The inbox is checked once per login, and again
 * only after a challenge it sent the page to has led back to a logged-in page.
 */
function loginWatch(login: InstagramLogin, ctx: LoginContext) {
  let url = "";
  let checkDue = true;
  let inChallenge = false;
  let userAgent = ctx.userAgent;

  return {
    async onPage(session: CdpSession) {
      await watchNavigations(session, (next) => {
        url = next;
        if (inChallenge && isLoggedInUrl(next, login.url)) {
          inChallenge = false;
          checkDue = true;
        }
      });
      await requestDesktopLayout(session);
      userAgent = (await pageUserAgent(session)) ?? userAgent;
    },
    async done({ cookies }: LoginState, session: CdpSession): Promise<Credentials | undefined> {
      const filled = cookiesNamed(cookies, login.domain, SESSION_COOKIES);
      if (!checkDue || filled === undefined || !isLoggedInUrl(url, login.url)) {
        return undefined;
      }
      checkDue = false;
      const check = await checkInbox({
        loginUrl: login.url,
        domain: login.domain,
        cookies,
        userAgent,
        fetch: login.fetch ?? ((request) => fetch(request)),
        signal: ctx.signal,
      });
      if (check.kind === "challenge") {
        inChallenge = true;
        ctx.show({ kind: "text", text: CHALLENGE_TEXT });
        await session.call("Page.navigate", { url: check.url });
        return undefined;
      }
      const device = deviceCookiesOf(cookies, login.domain);
      return Object.keys(device).length === 0
        ? filled
        : { ...filled, deviceCookies: JSON.stringify(device) };
    },
  };
}

export function browserLogin(login: InstagramLogin): LoginMethod {
  return {
    id: "browser",
    label: "브라우저",
    fills: [...SESSION_COOKIES, "deviceCookies", "userAgent"],
    skips: [],
    provider: () => undefined,
    available: () => true,
    async run(ctx) {
      const watch = loginWatch(login, ctx);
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
        onPage: (session) => watch.onPage(session),
        done: (state, session) => watch.done(state, session),
      });
      return userAgent === "" ? value : { ...value, userAgent };
    },
  };
}
