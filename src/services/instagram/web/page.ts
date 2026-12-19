import { AdapterError } from "../../../core/errors.ts";
import type { Fetch, SessionCell } from "../api.ts";
import type { PageConfig } from "../realtime/page-config.ts";
import { loadDocument } from "./document-request.ts";
import { noTokens } from "./verdicts.ts";

export const LOGGED_OUT_TEXT = "인스타 로그인이 풀렸어요. /연결 인스타 를 다시 해 주세요";

async function loadPage(url: string, cell: SessionCell, fetcher: Fetch) {
  const { config, fingerprint } = await loadDocument(url, cell, fetcher, Date.now, () =>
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
  cell: SessionCell,
  fetcher: Fetch,
  attempts: number,
): PageHolder {
  let loaded: PageConfig | undefined;
  let inFlight: Promise<PageConfig> | undefined;

  const load = async (): Promise<PageConfig> => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const page = await loadPage(url, cell, fetcher);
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
