import type { IgSession } from "../profile.ts";
import { isRecord } from "../wire.ts";
import { jarHeader } from "./cookie-jar.ts";

/** `navigator.userAgentData` of the browser that logged in (its low-entropy part). */
export interface ClientHints {
  readonly brands: readonly { readonly brand: string; readonly version: string }[];
  readonly platform: string;
  readonly mobile: boolean;
}

/** `x-asbd-id` of the web app (mautrix `pkg/messagix/useragent/useragent.go:45`). */
const ASBD_ID = "359341";
const NAVIGATION_ACCEPT =
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
const QUOTE_FREE = /^[^"\r\n\\]*$/;

/** The stored `clientHints` JSON; anything else counts as none. */
export function parseClientHints(text: string | undefined): ClientHints | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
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
  return brands.length === 0 ? undefined : { brands, platform, mobile };
}

/** What a UA alone tells: its Chrome major version and its OS, as `userAgentData` would name it. */
function hintsFromUserAgent(userAgent: string): ClientHints | undefined {
  const major = /Chrome\/(\d+)/.exec(userAgent)?.[1];
  const platform = /CrOS/.test(userAgent)
    ? "Chrome OS"
    : /Macintosh|Mac OS X/.test(userAgent)
      ? "macOS"
      : /Windows/.test(userAgent)
        ? "Windows"
        : /Linux/.test(userAgent)
          ? "Linux"
          : undefined;
  if (major === undefined || platform === undefined) return undefined;
  const brands = [
    { brand: "Not-A.Brand", version: "99" },
    { brand: "Google Chrome", version: major },
    { brand: "Chromium", version: major },
  ];
  return { brands, platform, mobile: false };
}

/**
 * The `sec-ch-ua` set a Chrome sends on every request, from the stored client hints, else from the
 * UA. The high-entropy hints (full version list, platform version) are never sent: low-entropy
 * data cannot give them.
 */
function clientHintHeaders(session: IgSession): Record<string, string> {
  const hints = session.hints ?? hintsFromUserAgent(session.userAgent);
  if (hints === undefined) return {};
  return {
    "sec-ch-ua": hints.brands.map(({ brand, version }) => `"${brand}";v="${version}"`).join(", "),
    "sec-ch-ua-mobile": hints.mobile ? "?1" : "?0",
    "sec-ch-ua-platform": `"${hints.platform}"`,
    "sec-ch-prefers-color-scheme": "light",
  };
}

/**
 * What every web request of a browser login's session carries, like a Chrome on instagram.com
 * (mautrix `pkg/messagix/httpclient/http.go:709-748`): the UA, the whole jar, the language, `dpr`
 * and `viewport-width` from the `dpr` and `wd` cookies (else 1 and 1920), `x-asbd-id` and the
 * client hints.
 */
export function browserHeaders(session: IgSession): Record<string, string> {
  const width = /^(\d+)x\d+$/.exec(session.jar["wd"] ?? "")?.[1];
  return {
    "user-agent": session.userAgent,
    cookie: jarHeader(session.jar),
    "accept-language": "en-US,en;q=0.9",
    dpr: /^\d+(\.\d+)?$/.test(session.jar["dpr"] ?? "") ? (session.jar["dpr"] ?? "1") : "1",
    "viewport-width": width ?? "1920",
    "x-asbd-id": ASBD_ID,
    ...clientHintHeaders(session),
  };
}

/** A top-level navigation's request for a page: no API headers at all. */
export const documentHeaders = (session: IgSession): Record<string, string> => ({
  ...browserHeaders(session),
  accept: NAVIGATION_ACCEPT,
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
});
