import type { CdpParams, CdpSession } from "../../auth/cdp.ts";
import type { HeaderValues } from "./web/browser-headers.ts";
import { isRecord } from "./wire.ts";

/** The only header names that ever leave the listener; cookies and tokens are never copied. */
const ALLOWED = ["accept", "accept-language", "sec-ch-prefers-color-scheme"] as const;
type Allowed = Partial<Record<(typeof ALLOWED)[number], string>>;

/** The allowlisted names of a CDP `Network.Headers` object, whatever their casing. */
export function allowedOf(headers: unknown): Allowed {
  if (!isRecord(headers)) return {};
  const out: Allowed = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    const known = ALLOWED.find((allowed) => allowed === lower);
    if (known !== undefined && typeof value === "string") out[known] = value;
  }
  return out;
}

/** What the browser sent on one document load: the values termsg stores, and the scheme's copy. */
export interface RecordedValues {
  readonly values: HeaderValues;
  /** `sec-ch-prefers-color-scheme` as sent on the navigation; only the proof cross-checks it. */
  readonly colorScheme: string | undefined;
}

/**
 * Listens, without changing anything, to `Network.requestWillBeSent` and
 * `Network.requestWillBeSentExtraInfo` of the login page, joined by `requestId` (#97 R2). Chrome
 * puts the network stack's `accept` and `accept-language` in the extra info only (R2 probe), which
 * may come before or after the request; a value in both is the same. For each document (its
 * `loaderId`) it remembers its navigation request and its first `POST` to `graphqlUrl`. `of` then
 * gives the navigation's `accept` and `accept-language` and that `fetch`'s `accept`.
 */
export function browserHeaderValues(session: CdpSession, graphqlUrl: URL) {
  const sent = new Map<string, Allowed>();
  const extra = new Map<string, Allowed>();
  const documents = new Map<string, string>();
  const fetches = new Map<string, string>();
  const merge = (into: Map<string, Allowed>, requestId: unknown, headers: unknown) => {
    if (typeof requestId !== "string") return;
    into.set(requestId, { ...into.get(requestId), ...allowedOf(headers) });
  };
  const isGraphqlPost = (request: CdpParams) => {
    const { method, url } = request;
    if (method !== "POST" || typeof url !== "string" || !URL.canParse(url)) return false;
    const target = new URL(url);
    return target.origin === graphqlUrl.origin && target.pathname === graphqlUrl.pathname;
  };
  const stops = [
    session.on("Network.requestWillBeSent", (params) => {
      const { requestId, loaderId, type, request } = params;
      if (typeof requestId !== "string" || !isRecord(request)) return;
      merge(sent, requestId, request["headers"]);
      if (typeof loaderId !== "string") return;
      if (type === "Document" && requestId === loaderId) documents.set(loaderId, requestId);
      if (isGraphqlPost(request) && !fetches.has(loaderId)) fetches.set(loaderId, requestId);
    }),
    session.on("Network.requestWillBeSentExtraInfo", (params) => {
      merge(extra, params["requestId"], params["headers"]);
    }),
  ];
  const valuesOf = (requestId: string | undefined): Allowed =>
    requestId === undefined ? {} : { ...sent.get(requestId), ...extra.get(requestId) };

  const of = (loaderId: string | undefined): RecordedValues | undefined => {
    if (loaderId === undefined) return undefined;
    const navigation = valuesOf(documents.get(loaderId));
    const fetchAccept = valuesOf(fetches.get(loaderId)).accept;
    const navigationAccept = navigation.accept;
    const acceptLanguage = navigation["accept-language"];
    if (navigationAccept === undefined || acceptLanguage === undefined) return undefined;
    return {
      values: {
        navigationAccept,
        acceptLanguage,
        ...(fetchAccept === undefined ? {} : { fetchAccept }),
      },
      colorScheme: navigation["sec-ch-prefers-color-scheme"],
    };
  };
  return {
    of,
    stop() {
      for (const stop of stops) stop();
    },
  };
}
