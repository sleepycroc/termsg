import type { CdpParams, CdpSession } from "../../auth/cdp.ts";
import type { PageConfig, StoredPage } from "./realtime/page-config.ts";
import { isRecord } from "./wire.ts";

/** Whether the browser's own GraphQL request sent our `__dyn` / `__csr`; empty when none was seen. */
export type BrowserMatch = Pick<StoredPage, "dynEqual" | "csrEqual">;

/** The longest request body `Network.requestWillBeSent` carries once `Network.enable` asks for it. */
export const MAX_POST_DATA = 65_536;

/** The form a POST request sent, from its `postDataEntries` (base64 `bytes`, CDP `Network.Request`). */
function formOf(request: CdpParams): URLSearchParams | undefined {
  const entries = Array.isArray(request["postDataEntries"]) ? request["postDataEntries"] : [];
  const parts = entries.filter(isRecord).map((entry) => entry["bytes"]);
  if (parts.length === 0 || !parts.every((part) => typeof part === "string")) return undefined;
  const body = parts.map((part) => Buffer.from(part, "base64").toString("utf8")).join("");
  return new URLSearchParams(body);
}

/**
 * Listens, without changing anything, to the login page's `Network.requestWillBeSent` and keeps the
 * form of the first `POST` to `graphqlUrl` each document (its `loaderId`) sends. `match` then says
 * whether that document's request carried the same `__dyn` and `__csr` as `page`, the config read
 * from the same document; only these two yes/no flags ever leave here, never a value.
 */
export function browserEnvelope(session: CdpSession, graphqlUrl: URL) {
  const sent = new Map<string, URLSearchParams>();
  const stop = session.on("Network.requestWillBeSent", (params) => {
    const { loaderId, request } = params;
    if (typeof loaderId !== "string" || sent.has(loaderId) || !isRecord(request)) return;
    const { method, url } = request;
    if (method !== "POST" || typeof url !== "string" || !URL.canParse(url)) return;
    const target = new URL(url);
    if (target.origin !== graphqlUrl.origin || target.pathname !== graphqlUrl.pathname) return;
    const form = formOf(request);
    if (form !== undefined) sent.set(loaderId, form);
  });
  const match = (loaderId: string | undefined, page: PageConfig): BrowserMatch => {
    const form = loaderId === undefined ? undefined : sent.get(loaderId);
    if (form === undefined) return {};
    return {
      dynEqual: (form.get("__dyn") ?? undefined) === page.dyn,
      csrEqual: (form.get("__csr") ?? undefined) === page.csr,
    };
  };
  return { stop, match };
}
