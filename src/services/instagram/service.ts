import type { ServiceDefinition } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import {
  createInstagramAdapter,
  DEFAULT_INSTAGRAM_OPTIONS,
  transportOptions,
  type InstagramOptions,
} from "./adapter.ts";
import { browserLogin, INSTAGRAM_LOGIN, type InstagramLogin } from "./login.ts";
import { openTransport } from "./transport.ts";

const SETUP_DOC = "docs/services/instagram.md";

const NOTICE =
  "termsg reads and sends Instagram DMs through Instagram's unofficial web and mobile APIs using your " +
  "browser session cookies. Instagram does not support this: it may ask you to log in again, " +
  "show a security challenge, or restrict the account. termsg polls slowly and never resends.";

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
      {
        key: "deviceCookies",
        label: "device cookies",
        secret: true,
        hidden: true,
        help: "mid, ig_did, datr, shbid, shbts and rur of the browser login, as JSON",
      },
      {
        key: "userAgent",
        label: "browser user agent",
        secret: false,
        hidden: true,
        help: "the User-Agent of the browser that logged in",
      },
      {
        key: "pageConfig",
        label: "inbox page config",
        secret: true,
        hidden: true,
        help: "the request tokens and ids the browser login read from the inbox page, as JSON",
      },
      {
        key: "cookieJar",
        label: "browser cookies",
        secret: true,
        hidden: true,
        help: "every instagram.com cookie of the browser login, as JSON; every request sends it",
      },
      {
        key: "clientHints",
        label: "browser client hints",
        secret: false,
        hidden: true,
        help: "navigator.userAgentData of the browser that logged in, as JSON",
      },
      {
        key: "headerValues",
        label: "browser header values",
        secret: false,
        hidden: true,
        help: "the accept and accept-language the browser that logged in sent, as JSON",
      },
    ],
    logins: [browserLogin(login)],
    notice: () => NOTICE,
    create: (ctx) => createInstagramAdapter(ctx, options),
    async verify(ctx) {
      const opened = openTransport(ctx, transportOptions(options));
      const inbox = await opened.transport.refresh();
      if (inbox.viewer === undefined) {
        throw new AdapterError("auth", "Instagram returned the inbox without the viewer account");
      }
      return { account: inbox.viewer.name };
    },
  };
}

export const instagramService = createInstagramService();
