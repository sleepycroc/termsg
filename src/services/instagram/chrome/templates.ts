import { unknownHeaderError } from "./texts.ts";

/**
 * Where the templates come from: a throwaway headless capture (#88 D14), names and order only.
 * PR-B replaces them with the reviewed `expected-client.json`.
 */
export const TEMPLATE_RECORD = {
  provisional: true,
  browser: "Aside 2.0.2651.161 (headless, Chrome/159.0.8154.109)",
  chromeMajor: 159,
  runs: 5,
  date: "2026-12-20",
} as const;

export const ACCEPT_ENCODING = "gzip, deflate, br, zstd";

/** The headers a request kind sends after the pseudo-headers, in Chrome's order. */
interface Template {
  readonly names: readonly string[];
  /** Set here, not by the caller: Chrome's `priority` for the kind. */
  readonly priority: string;
}

/** Keyed by `sec-fetch-mode`: `navigate` is a document load, `cors` a GraphQL `fetch`. */
export const TEMPLATES: Readonly<Record<string, Template>> = {
  navigate: {
    names: [
      "dpr",
      "viewport-width",
      "sec-ch-ua",
      "sec-ch-ua-mobile",
      "sec-ch-ua-platform",
      "sec-ch-prefers-color-scheme",
      "upgrade-insecure-requests",
      "user-agent",
      "accept",
      "sec-fetch-site",
      "sec-fetch-mode",
      "sec-fetch-user",
      "sec-fetch-dest",
      "accept-encoding",
      "accept-language",
      "cookie",
      "priority",
    ],
    priority: "u=0, i",
  },
  cors: {
    names: [
      "content-length",
      "sec-ch-ua-platform",
      "viewport-width",
      "sec-ch-ua",
      "sec-ch-ua-mobile",
      "x-ig-app-id",
      "x-fb-lsd",
      "accept",
      "content-type",
      "x-csrftoken",
      "x-ig-max-touch-points",
      "x-fb-friendly-name",
      "x-asbd-id",
      "x-mid",
      "dpr",
      "sec-ch-prefers-color-scheme",
      "user-agent",
      "x-ig-www-claim",
      "origin",
      "sec-fetch-site",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "referer",
      "accept-encoding",
      "accept-language",
      "cookie",
      "priority",
    ],
    priority: "u=1, i",
  },
};

/**
 * The request's headers in its template's order, with `priority`, `accept-encoding` and the body's
 * `content-length` filled in. The cookie goes out as one field per crumb, as Chrome sends it over
 * HTTP/2. A header the template does not name, or a request without a known `sec-fetch-mode`, is
 * an error: nothing is ever appended unchecked.
 */
export function orderedHeaders(
  headers: Headers,
  method: string,
  bodyLength: number,
): [string, string][] {
  const mode = headers.get("sec-fetch-mode") ?? "";
  const template = Object.hasOwn(TEMPLATES, mode) ? TEMPLATES[mode] : undefined;
  if (template === undefined) throw unknownHeaderError(`sec-fetch-mode ${mode || "(none)"}`);
  const values = new Map<string, string>(headers);
  values.set("priority", template.priority);
  values.set("accept-encoding", ACCEPT_ENCODING);
  if (method !== "GET" && method !== "HEAD") values.set("content-length", String(bodyLength));
  const unknown = [...values.keys()].find((name) => !template.names.includes(name));
  if (unknown !== undefined) throw unknownHeaderError(unknown);
  return template.names.flatMap((name): [string, string][] => {
    const value = values.get(name);
    if (value === undefined) return [];
    if (name !== "cookie") return [[name, value]];
    return value
      .split(/;\s*/)
      .flatMap((crumb): [string, string][] => (crumb === "" ? [] : [["cookie", crumb]]));
  });
}
