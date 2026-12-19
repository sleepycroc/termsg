import { AdapterError } from "../../../core/errors.ts";
import { exchange, type Fetch, type SessionCell } from "../api.ts";
import { RATE_LIMITED_TEXT } from "../login-check.ts";
import { htmlScripts } from "../realtime/page-parse.ts";
import { documentHeaders } from "./browser-headers.ts";
import { readPage, type PageOrigin, type PageRead } from "./fingerprint.ts";
import {
  isInstagram,
  otherHost,
  sessionEnded,
  TOO_MANY_HOPS_TEXT,
  verdictError,
  verdictOf,
} from "./verdicts.ts";

const PAGE_TIMEOUT_MS = 20_000;
const MAX_HOPS = 5;

/**
 * Loads the inbox page as a browser navigation does, with the session's jar, and reads its config.
 * Redirects are followed by hand, at most 5, only to https on instagram.com, and each target is
 * judged first (mautrix `pkg/messagix/httpclient/http.go:485-531`). Every response's cookies go
 * into the jar, except one that clears `sessionid`, which ends the session.
 */
export async function loadDocument(
  url: string,
  cell: SessionCell,
  fetcher: Fetch,
  now: () => number,
  randomId: () => string,
): Promise<PageRead> {
  let target = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    const response = await exchange(
      fetcher,
      new Request(target.href, {
        redirect: "manual",
        headers: documentHeaders(cell.get()),
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      }),
    );
    const ended = sessionEnded(response, now());
    if (ended !== undefined) throw ended;
    cell.absorb(response);
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      await response.body?.cancel();
      const next = new URL(location, target);
      if (!isInstagram(next)) throw otherHost(next.host);
      const verdict = verdictOf(next.pathname);
      if (verdict !== undefined) throw verdictError(verdict);
      target = next;
      continue;
    }
    if (response.status === 429) throw new AdapterError("rate_limited", RATE_LIMITED_TEXT);
    if (response.status >= 500) {
      throw new AdapterError("network", `인스타 받은편지함이 HTTP ${response.status}로 답했어요`);
    }
    if (!response.ok) {
      throw new AdapterError(
        "unavailable",
        `인스타 받은편지함이 HTTP ${response.status}로 답했어요`,
      );
    }
    const origin: PageOrigin = {
      source: "http",
      path: target.pathname,
      status: response.status,
      navigation: true,
    };
    return readPage(htmlScripts(await response.text()), origin, randomId);
  }
  throw new AdapterError("unavailable", TOO_MANY_HOPS_TEXT);
}
