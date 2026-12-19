import type { CdpParams, CdpSession } from "../../auth/cdp.ts";
import { isRecord } from "./wire.ts";

export interface FakeDocument {
  /** What `Page.getResourceContent` gives; `undefined` makes the call fail. */
  readonly html: string | undefined;
  /** The JSON script texts the DOM still holds after load (scripts can remove themselves). */
  readonly dom?: readonly string[];
}

export interface FakePageScript {
  /** The documents by URL; a URL without one is an empty page. */
  readonly documents: Readonly<Record<string, FakeDocument>>;
  /** Where a navigation to a URL ends up instead (a server redirect). */
  readonly redirects?: Readonly<Record<string, string>>;
  /** No navigation ever fires `Page.loadEventFired`. */
  readonly neverLoads?: boolean;
  /** `navigator.userAgentData`, or `null` for a browser without it. */
  readonly hints?: unknown;
  /** `navigator.userAgent`; the fake browser's session answers it with nothing otherwise. */
  readonly userAgent?: string;
}

const HINTS = {
  brands: [
    { brand: "Chromium", version: "141" },
    { brand: "Not?A_Brand", version: "8" },
  ],
  platform: "macOS",
  mobile: false,
};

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
  const navigated: string[] = [];
  const read: string[] = [];
  let url = "about:blank";
  const document = () => script.documents[url] ?? { html: "<html></html>" };

  const wrap = (session: CdpSession): CdpSession => {
    const known = wrapped.get(session);
    if (known !== undefined) return known;
    session.on("Page.frameNavigated", (params) => {
      const frame = params["frame"];
      if (isRecord(frame) && frame["parentId"] === undefined && typeof frame["url"] === "string") {
        url = frame["url"];
      }
    });
    const page: CdpSession = {
      async call(method, params = {}) {
        if (method === "Page.navigate") {
          const target = String(params["url"]);
          navigated.push(target);
          const result = await session.call(method, params);
          url = script.redirects?.[target] ?? target;
          if (script.neverLoads !== true) for (const listener of loadListeners) listener({});
          return result;
        }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", url } } };
        if (method === "Page.getResourceContent") {
          read.push(String(params["url"]));
          const { html } = document();
          if (html === undefined) throw new Error("CDP No resource with given URL found");
          return { content: html, base64Encoded: false };
        }
        const expression = typeof params["expression"] === "string" ? params["expression"] : "";
        if (method === "Runtime.evaluate" && expression.includes("userAgentData")) {
          const hints = script.hints === undefined ? HINTS : script.hints;
          return valueOf(hints === null ? "" : JSON.stringify(hints));
        }
        if (method === "Runtime.evaluate" && expression === "navigator.userAgent") {
          return script.userAgent === undefined
            ? session.call(method, params)
            : valueOf(script.userAgent);
        }
        if (method === "Runtime.evaluate" && expression === "document.readyState") {
          return valueOf("complete");
        }
        if (method === "Runtime.evaluate" && expression.includes("application/json")) {
          const json = document().dom ?? [];
          return valueOf(
            JSON.stringify({ json, sjs: json.length, title: "Instagram", bytes: 100 }),
          );
        }
        return session.call(method, params);
      },
      on(method, listener) {
        if (method !== "Page.loadEventFired") return session.on(method, listener);
        loadListeners.add(listener);
        return () => loadListeners.delete(listener);
      },
    };
    wrapped.set(session, page);
    return page;
  };
  return { wrap, navigated, read, listeners: () => loadListeners.size };
}
