import type { CdpParams, CdpSession } from "../../auth/cdp.ts";
import { isRecord } from "./wire.ts";

export interface FakeDocument {
  /** What `Page.getResourceContent` gives; `undefined` makes the call fail. */
  readonly html: string | undefined;
  /** The JSON script texts the DOM still holds after load (scripts can remove themselves). */
  readonly dom?: readonly string[];
  /** The DOM's `<script id="__eqmc">` text, which stays after load. */
  readonly eqmc?: string;
  /**
   * The requests the document's own scripts send as it commits, in order, each reported by
   * `Network.requestWillBeSent` with the document's loader id: `[method, path, form body]`.
   */
  readonly sends?: readonly (readonly [string, string, string])[];
}

export interface FakePageScript {
  /** The documents by URL; a URL without one is an empty page. */
  readonly documents: Readonly<Record<string, FakeDocument>>;
  /** Where a navigation to a URL ends up instead (a server redirect). */
  readonly redirects?: Readonly<Record<string, string>>;
  /** No navigation ever fires `Page.loadEventFired`. */
  readonly neverLoads?: boolean;
  /**
   * A navigation first fires the previous document's `Page.loadEventFired`, and the new document
   * commits and loads only two ticks later.
   */
  readonly staleLoad?: boolean;
  /**
   * What the client hints read gives on an HTTPS page (`userAgentData` with the page traits), or
   * `null` for a browser without it. Like Chrome, a page that is not HTTPS (about:blank) has none.
   */
  readonly hints?: unknown;
  /** What the hints read gives on these URLs instead, HTTPS or not (a page that should not be read). */
  readonly hintsAt?: Readonly<Record<string, unknown>>;
  /** The first hints read is rejected, as a CDP call is when the page navigates away mid-read. */
  readonly hintsRejectOnce?: boolean;
  /**
   * The header values Chrome's network stack adds, reported only by
   * `Network.requestWillBeSentExtraInfo` (#97 R2 probe): each navigation's `accept` and
   * `accept-language`, and each sent request's `accept`. Every one also carries a cookie.
   */
  readonly sent?: { readonly navigationAccept: string; readonly fetchAccept: string };
  /** `navigator.userAgent`; the browser's own answer otherwise. */
  readonly userAgent?: string;
}

export const PAGE_HINTS = {
  brands: [
    { brand: "Chromium", version: "141" },
    { brand: "Not?A_Brand", version: "8" },
  ],
  platform: "macOS",
  mobile: false,
  maxTouchPoints: 0,
  devicePixelRatio: 2,
  innerWidth: 1280,
  colorScheme: "dark",
};
export const PAGE_SENT = {
  navigationAccept: "text/html,application/xhtml+xml,image/jxl,*/*;q=0.8",
  fetchAccept: "*/*",
};
export const PAGE_LANGUAGE = "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7";
/** The cookie every fake request carries in its extra info; it must never leave a listener. */
export const PAGE_COOKIE = "sessionid=111%3Aabc; csrftoken=csrf-1";

const valueOf = (value: unknown) => ({ result: { value } });

/**
 * Stands in for the login page's document calls on top of the fake browser's session: it tracks
 * the main frame's URL (from the page's own navigations and from `Page.navigate`), fires
 * `Page.loadEventFired` after each navigation it serves, and answers `Page.getFrameTree`,
 * `Page.getResourceContent` and the capture's `Runtime.evaluate` calls. Everything else goes to the
 * real session.
 */
export function fakePage(script: FakePageScript) {
  const wrapped = new WeakMap<CdpSession, CdpSession>();
  const loadListeners = new Set<(params: CdpParams) => void>();
  const requestListeners = new Set<(params: CdpParams) => void>();
  const extraListeners = new Set<(params: CdpParams) => void>();
  const sent = script.sent ?? PAGE_SENT;
  let rejectHints = script.hintsRejectOnce === true;
  const navigated: string[] = [];
  const read: string[] = [];
  let url = "about:blank";
  let loader = 0;
  let pending: { ticks: number; readonly url: string } | undefined;
  const fireLoad = () => {
    for (const listener of loadListeners) listener({});
  };
  const report = (requestId: string, params: CdpParams, accept: string) => {
    // The extra info comes first here, as Chrome may send it before the request.
    const headers = { Accept: accept, "Accept-Language": PAGE_LANGUAGE, Cookie: PAGE_COOKIE };
    for (const listener of extraListeners) listener({ requestId, headers });
    for (const listener of requestListeners) listener(params);
  };
  const commit = (to: string) => {
    url = to;
    loader += 1;
    const loaderId = `L${loader}`;
    report(
      loaderId,
      { requestId: loaderId, loaderId, type: "Document", request: { url: to, method: "GET" } },
      sent.navigationAccept,
    );
    for (const [index, [method, path, body]] of (script.documents[to]?.sends ?? []).entries()) {
      const request = {
        url: new URL(path, to).href,
        method,
        hasPostData: true,
        postDataEntries: [{ bytes: Buffer.from(body).toString("base64") }],
      };
      const requestId = `R${loader}.${index}`;
      report(requestId, { requestId, loaderId, type: "Fetch", request }, sent.fetchAccept);
    }
  };
  const document = () => script.documents[url] ?? { html: "<html></html>" };

  const wrap = (session: CdpSession): CdpSession => {
    const known = wrapped.get(session);
    if (known !== undefined) return known;
    session.on("Page.frameNavigated", (params) => {
      const frame = params["frame"];
      if (isRecord(frame) && frame["parentId"] === undefined && typeof frame["url"] === "string") {
        commit(frame["url"]);
      }
    });
    const page: CdpSession = {
      async call(method, params = {}) {
        if (method === "Page.navigate") {
          const target = String(params["url"]);
          navigated.push(target);
          const result = await session.call(method, params);
          const landing = script.redirects?.[target] ?? target;
          if (script.staleLoad === true) {
            pending = { ticks: 2, url: landing };
            fireLoad();
            return { ...(isRecord(result) ? result : {}), loaderId: `L${loader + 1}` };
          }
          commit(landing);
          if (script.neverLoads !== true) fireLoad();
          return { ...(isRecord(result) ? result : {}), loaderId: `L${loader}` };
        }
        if (method === "Page.getFrameTree") {
          return { frameTree: { frame: { id: "main", url, loaderId: `L${loader}` } } };
        }
        if (method === "Page.getResourceContent") {
          read.push(String(params["url"]));
          const { html } = document();
          if (html === undefined) throw new Error("CDP No resource with given URL found");
          return { content: html, base64Encoded: false };
        }
        const expression = typeof params["expression"] === "string" ? params["expression"] : "";
        if (method === "Runtime.evaluate" && expression.includes("userAgentData")) {
          if (rejectHints && url.startsWith("https:")) {
            rejectHints = false;
            throw new Error("CDP Execution context was destroyed.");
          }
          if (script.hintsAt !== undefined && Object.hasOwn(script.hintsAt, url)) {
            return valueOf(JSON.stringify(script.hintsAt[url]));
          }
          const hints = script.hints === undefined ? PAGE_HINTS : script.hints;
          const secure = url.startsWith("https:");
          return valueOf(hints === null || !secure ? "" : JSON.stringify(hints));
        }
        if (
          method === "Runtime.evaluate" &&
          expression === "navigator.userAgent" &&
          script.userAgent !== undefined
        ) {
          return valueOf(script.userAgent);
        }
        if (method === "Runtime.evaluate" && expression === "document.readyState") {
          return valueOf("complete");
        }
        if (method === "Runtime.evaluate" && expression.includes("application/json")) {
          const { dom: json = [], eqmc = null } = document();
          return valueOf(
            JSON.stringify({ json, sjs: json.length, eqmc, title: "Instagram", bytes: 100 }),
          );
        }
        return session.call(method, params);
      },
      on(method, listener) {
        const own =
          method === "Page.loadEventFired"
            ? loadListeners
            : method === "Network.requestWillBeSent"
              ? requestListeners
              : method === "Network.requestWillBeSentExtraInfo"
                ? extraListeners
                : undefined;
        if (own === undefined) return session.on(method, listener);
        own.add(listener);
        return () => own.delete(listener);
      },
    };
    wrapped.set(session, page);
    return page;
  };
  /** Called by the login on every tick: a pending stale-load navigation commits and loads in time. */
  const tick = () => {
    if (pending === undefined) return;
    pending.ticks -= 1;
    if (pending.ticks > 0) return;
    commit(pending.url);
    pending = undefined;
    fireLoad();
  };
  return {
    wrap,
    tick,
    navigated,
    read,
    listeners: () => loadListeners.size + requestListeners.size + extraListeners.size,
  };
}
