import type { IgSession } from "../profile.ts";
import { isRecord } from "../wire.ts";
import { jarHeader } from "./cookie-jar.ts";

/**
 * `navigator.userAgentData` of the browser that logged in (its low-entropy part), and what the
 * same read saw of the page: `navigator.maxTouchPoints`, `devicePixelRatio`, `innerWidth` and the
 * `prefers-color-scheme` media query. Credentials stored before #97 have the hints only.
 */
export interface ClientHints {
  readonly brands: readonly { readonly brand: string; readonly version: string }[];
  readonly platform: string;
  readonly mobile: boolean;
  readonly maxTouchPoints?: number;
  readonly devicePixelRatio?: number;
  readonly innerWidth?: number;
  readonly colorScheme?: "light" | "dark";
}

/**
 * The non-secret header values the login browser itself sent (#97 R2): `accept` of its inbox
 * navigation and of that document's first GraphQL `fetch` (absent when none was seen), and its
 * `accept-language`.
 */
export interface HeaderValues {
  readonly navigationAccept: string;
  readonly fetchAccept?: string;
  readonly acceptLanguage: string;
}

/** `x-asbd-id` of the web app (mautrix `pkg/messagix/useragent/useragent.go:45`). */
const ASBD_ID = "359341";
/** Chrome 159's own `accept` of a navigation and of a `fetch` (#97 R2 probe, headless Aside 159). */
export const NAVIGATION_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
export const FETCH_ACCEPT = "*/*";
/** A stored session without recorded values keeps this; no language is guessed from the UA. */
export const ACCEPT_LANGUAGE = "en-US,en;q=0.9";
const QUOTE_FREE = /^[^"\r\n\\]*$/;
const HEADER_VALUE = /^[\t\x20-\x7e]+$/;

const parseJson = (text: string | undefined): unknown => {
  if (text === undefined || text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The page traits stored with the hints, each only when it has the type the read gives. */
function traitsOf(
  parsed: Readonly<Record<string, unknown>>,
): Pick<ClientHints, "maxTouchPoints" | "devicePixelRatio" | "innerWidth" | "colorScheme"> {
  const { maxTouchPoints, devicePixelRatio, innerWidth, colorScheme } = parsed;
  const touch =
    typeof maxTouchPoints === "number" && Number.isInteger(maxTouchPoints) && maxTouchPoints >= 0;
  const width = typeof innerWidth === "number" && Number.isInteger(innerWidth) && innerWidth > 0;
  const scheme = colorScheme === "light" || colorScheme === "dark" ? colorScheme : undefined;
  return {
    ...(touch ? { maxTouchPoints } : {}),
    ...(typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? { devicePixelRatio } : {}),
    ...(width ? { innerWidth } : {}),
    ...(scheme === undefined ? {} : { colorScheme: scheme }),
  };
}

/** The stored `clientHints` JSON; anything else counts as none. */
export function parseClientHints(text: string | undefined): ClientHints | undefined {
  const parsed = parseJson(text);
  if (!isRecord(parsed) || !Array.isArray(parsed["brands"])) return undefined;
  const { platform, mobile } = parsed;
  const brands = parsed["brands"].flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const { brand, version } = entry;
    return typeof brand === "string" && typeof version === "string" ? [{ brand, version }] : [];
  });
  const clean = [platform, ...brands.flatMap((entry) => [entry.brand, entry.version])].every(
    (value) => typeof value === "string" && QUOTE_FREE.test(value),
  );
  if (!clean || typeof platform !== "string" || typeof mobile !== "boolean") return undefined;
  return brands.length === 0 ? undefined : { brands, platform, mobile, ...traitsOf(parsed) };
}

/** The stored `headerValues` JSON; anything else, or a value no header may carry, counts as none. */
export function parseHeaderValues(text: string | undefined): HeaderValues | undefined {
  const parsed = parseJson(text);
  if (!isRecord(parsed)) return undefined;
  const { navigationAccept, fetchAccept, acceptLanguage } = parsed;
  const valid = (value: unknown): value is string =>
    typeof value === "string" && HEADER_VALUE.test(value);
  if (!valid(navigationAccept) || !valid(acceptLanguage)) return undefined;
  if (fetchAccept !== undefined && !valid(fetchAccept)) return undefined;
  return {
    navigationAccept,
    acceptLanguage,
    ...(fetchAccept === undefined ? {} : { fetchAccept }),
  };
}

/**
 * The `sec-ch-ua` set a Chrome sends on every request, from the stored client hints only: a
 * session without them sends none (#97 R6). The high-entropy hints (full version list, platform
 * version) are never sent: low-entropy data cannot give them.
 */
function clientHintHeaders(session: HeaderSource): Record<string, string> {
  const { hints } = session;
  if (hints === undefined) return {};
  return {
    "sec-ch-ua": hints.brands.map(({ brand, version }) => `"${brand}";v="${version}"`).join(", "),
    "sec-ch-ua-mobile": hints.mobile ? "?1" : "?0",
    "sec-ch-ua-platform": `"${hints.platform}"`,
    "sec-ch-prefers-color-scheme": hints.colorScheme ?? "light",
  };
}

/** What the headers are built from: a stored session, or a login's live browser. */
export type HeaderSource = Pick<IgSession, "jar" | "userAgent" | "hints" | "values">;

/** The login browser's `accept-language`, else the default a session stored before #97 keeps. */
export const acceptLanguageOf = (session: Pick<HeaderSource, "values">): string =>
  session.values?.acceptLanguage ?? ACCEPT_LANGUAGE;

/** The `accept` of a page `fetch`: the login browser's own, else Chrome's. */
export const fetchAcceptOf = (session: Pick<HeaderSource, "values">): string =>
  session.values?.fetchAccept ?? FETCH_ACCEPT;

/** `navigator.maxTouchPoints` of the login browser; 0 (a desktop) for an older session. */
export const maxTouchPointsOf = (session: Pick<HeaderSource, "hints">): string =>
  String(session.hints?.maxTouchPoints ?? 0);

/**
 * The F4 flags (#97 R1), values masked: `headerValues=browser` when the session holds the login
 * browser's hints, page traits and header values, else `default`; `fetchAccept=browser` when the
 * login saw the page's own GraphQL `fetch`, else `default`.
 */
export function headerValueFlags(session: Pick<HeaderSource, "hints" | "values">): string[] {
  const { hints, values } = session;
  const browser =
    hints?.colorScheme !== undefined &&
    hints.devicePixelRatio !== undefined &&
    hints.maxTouchPoints !== undefined &&
    hints.innerWidth !== undefined &&
    values !== undefined;
  return [
    `headerValues=${browser ? "browser" : "default"}`,
    `fetchAccept=${values?.fetchAccept === undefined ? "default" : "browser"}`,
  ];
}

/** Whether a session sends Chrome's defaults for some value, so the owner should connect again. */
export const usesDefaultValues = (session: Pick<HeaderSource, "hints" | "values">): boolean =>
  headerValueFlags(session)[0] === "headerValues=default";

/**
 * What every request of a browser on instagram.com carries (mautrix
 * `pkg/messagix/httpclient/http.go:709-748`): the UA, the whole jar, the login browser's language,
 * `dpr` from the `dpr` cookie (else the browser's `devicePixelRatio`, else 1), `viewport-width` from
 * the `wd` cookie (else the browser's `innerWidth`, else 1920) and the client hints.
 */
function pageHeaders(session: HeaderSource): Record<string, string> {
  const width = /^(\d+)x\d+$/.exec(session.jar["wd"] ?? "")?.[1];
  const cookieDpr = session.jar["dpr"] ?? "";
  return {
    "user-agent": session.userAgent,
    cookie: jarHeader(session.jar),
    "accept-language": acceptLanguageOf(session),
    dpr: /^\d+(\.\d+)?$/.test(cookieDpr) ? cookieDpr : String(session.hints?.devicePixelRatio ?? 1),
    "viewport-width": width ?? String(session.hints?.innerWidth ?? 1920),
    ...clientHintHeaders(session),
  };
}

/** A web API request's base headers: the page's, and the web app's `x-asbd-id`. */
export const browserHeaders = (session: HeaderSource): Record<string, string> => ({
  ...pageHeaders(session),
  "x-asbd-id": ASBD_ID,
});

/**
 * A top-level navigation's request for a page: no API headers at all, not even `x-asbd-id`, which
 * a browser can only add to the page's own `fetch` calls.
 */
export const documentHeaders = (session: HeaderSource): Record<string, string> => ({
  ...pageHeaders(session),
  accept: session.values?.navigationAccept ?? NAVIGATION_ACCEPT,
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
});
