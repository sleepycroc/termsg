import { AdapterError } from "../../../core/errors.ts";
import type { Fetch } from "../api.ts";
import { CHALLENGE_TEXT } from "../login-check.ts";
import { cookieHeader, type IgSession } from "../profile.ts";
import type { PageConfig } from "../realtime/page-config.ts";
import { htmlScripts } from "../realtime/page-parse.ts";
import { readPage, type PageOrigin } from "./fingerprint.ts";
import { noTokens } from "./verdicts.ts";

export const LOGGED_OUT_TEXT = "인스타 로그인이 풀렸어요. /연결 인스타 를 다시 해 주세요";
const PAGE_TIMEOUT_MS = 20_000;

function clearsSession(response: Response): boolean {
  return response.headers.getSetCookie().some((line) => {
    const [pair = "", ...attributes] = line.split(";");
    const at = pair.indexOf("=");
    if (pair.slice(0, at).trim() !== "sessionid") return false;
    const value = pair.slice(at + 1).trim();
    return (
      value === "" ||
      value === '""' ||
      attributes.some((attribute) => /^\s*max-age\s*=\s*(-|0+\s*$)/i.test(attribute))
    );
  });
}

/**
 * The `auth` error a web response means, if any: a redirect to a challenge or checkpoint, to the
 * login, or a cleared `sessionid`.
 */
export function sessionEnded(response: Response): AdapterError | undefined {
  const location = response.headers.get("location") ?? "";
  if (response.status >= 300 && response.status < 400 && location !== "") {
    const path = new URL(location, "https://www.instagram.com").pathname;
    if (/\/(challenge|checkpoint)\//.test(path)) return new AdapterError("auth", CHALLENGE_TEXT);
    if (/^\/(accounts\/login|login\.php)/.test(path)) {
      return new AdapterError("auth", LOGGED_OUT_TEXT);
    }
  }
  if (response.status === 401 || clearsSession(response)) {
    return new AdapterError("auth", LOGGED_OUT_TEXT);
  }
  return undefined;
}

async function loadPage(url: string, session: IgSession, fetcher: Fetch) {
  const response = await fetcher(
    new Request(url, {
      redirect: "manual",
      headers: {
        Cookie: cookieHeader(session),
        "User-Agent": session.userAgent,
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    }),
  ).catch((error: unknown) => {
    throw new AdapterError(
      "network",
      `the Instagram inbox page could not be reached: ${String(error)}`,
      {
        cause: error,
      },
    );
  });
  const ended = sessionEnded(response);
  if (ended !== undefined) throw ended;
  if (!response.ok) {
    throw new AdapterError("network", `the Instagram inbox page answered HTTP ${response.status}`);
  }
  const origin: PageOrigin = {
    source: "http",
    path: new URL(url).pathname,
    status: response.status,
    navigation: false,
  };
  const { config, fingerprint } = readPage(htmlScripts(await response.text()), origin, () =>
    crypto.randomUUID(),
  );
  if (config === undefined) throw noTokens(fingerprint);
  const { viewerId, viewerFbid, username } = config;
  return viewerId === undefined && viewerFbid === undefined && username === undefined
    ? undefined
    : config;
}

/**
 * The one page config an adapter's GraphQL calls and realtime socket share. `current` loads it
 * once; `reload` replaces it (on GraphQL code 1357004 or a socket reconnect), and concurrent
 * reloads share one request. A page without the viewer is loaded again up to `attempts` times in
 * all, then means the session is logged out.
 */
export interface PageHolder {
  current(): Promise<PageConfig>;
  reload(): Promise<PageConfig>;
}

export function pageHolder(
  url: string,
  session: IgSession,
  fetcher: Fetch,
  attempts: number,
): PageHolder {
  let loaded: PageConfig | undefined;
  let inFlight: Promise<PageConfig> | undefined;

  const load = async (): Promise<PageConfig> => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const page = await loadPage(url, session, fetcher);
      if (page !== undefined) return page;
    }
    throw new AdapterError("auth", LOGGED_OUT_TEXT);
  };
  const reload = (): Promise<PageConfig> => {
    inFlight ??= load()
      .then((page) => {
        loaded = page;
        return page;
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  };
  return {
    current: () => (loaded === undefined ? reload() : Promise.resolve(loaded)),
    reload,
  };
}
