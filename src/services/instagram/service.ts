import { join } from "node:path";
import { findBrowser } from "../../auth/cookie-login-browser.ts";
import { cookieLogin, cookiesNamed, type CookieLoginOptions } from "../../auth/cookie-login.ts";
import type { ServiceDefinition } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import {
  createInstagramAdapter,
  DEFAULT_INSTAGRAM_OPTIONS,
  fetchInbox,
  type InstagramOptions,
} from "./adapter.ts";
import { igClient } from "./api.ts";
import { igCookies } from "./profile.ts";

const SETUP_DOC = "docs/services/instagram.md";

const NOTICE =
  "termsg reads and sends Instagram DMs through Instagram's unofficial mobile API using your " +
  "browser session cookies. Instagram does not support this: it may ask you to log in again, " +
  "show a security challenge, or restrict the account. termsg polls slowly and never resends.";

/** Where the browser login goes; tests point it at a page on 127.0.0.1 and a fake browser. */
export type InstagramLogin = Pick<CookieLoginOptions<unknown>, "url"> & {
  readonly domain: string;
} & Partial<Pick<CookieLoginOptions<unknown>, "launch" | "tick">>;

export const INSTAGRAM_LOGIN: InstagramLogin = {
  url: "https://www.instagram.com/accounts/login/",
  domain: "instagram.com",
};

const COOKIES = ["sessionid", "csrftoken", "ds_user_id"];

export function createInstagramService(
  options: InstagramOptions = DEFAULT_INSTAGRAM_OPTIONS,
  login: InstagramLogin = INSTAGRAM_LOGIN,
): ServiceDefinition {
  return {
    id: "instagram",
    credentials: [
      {
        key: "sessionid",
        label: "sessionid cookie",
        secret: true,
        help: `the sessionid cookie of instagram.com from your logged-in browser; see ${SETUP_DOC}`,
      },
      {
        key: "csrftoken",
        label: "csrftoken cookie",
        secret: true,
        help: "the csrftoken cookie of instagram.com from the same browser",
      },
      {
        key: "ds_user_id",
        label: "ds_user_id cookie",
        secret: false,
        help: "the ds_user_id cookie of instagram.com (your numeric account id)",
      },
    ],
    logins: [
      {
        id: "browser",
        label: "브라우저",
        fills: COOKIES,
        skips: [],
        provider: () => undefined,
        available: () => true,
        async run(ctx) {
          const { domain, ...page } = login;
          const { value } = await cookieLogin({
            ...page,
            browser: findBrowser(ctx.browserPath),
            profiles: join(ctx.stateDir, "login-profiles"),
            signal: ctx.signal,
            waiting: () => ctx.waiting(),
            done: async ({ cookies }) => cookiesNamed(cookies, domain, COOKIES),
          });
          return value;
        },
      },
    ],
    notice: () => NOTICE,
    create: (ctx) => createInstagramAdapter(ctx, options),
    async verify(ctx) {
      const inbox = await fetchInbox(igClient(igCookies(ctx.credentials), options.fetch));
      if (inbox.viewer === undefined) {
        throw new AdapterError("auth", "Instagram returned the inbox without the viewer account");
      }
      return { account: inbox.viewer.name };
    },
  };
}

export const instagramService = createInstagramService();
