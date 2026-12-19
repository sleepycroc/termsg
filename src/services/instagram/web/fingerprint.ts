import { parsePageConfig, type PageConfig } from "../realtime/page-config.ts";
import type { PageScripts } from "../realtime/page-parse.ts";

/** Where a page document came from: the login browser's received resource, its DOM, or a request. */
export type PageSource = "resource" | "dom" | "http";

export interface PageOrigin {
  readonly source: PageSource;
  /** The final URL's path, without the query. */
  readonly path: string;
  readonly status: number | undefined;
  /** Whether the request carried a browser navigation's `sec-fetch-*` headers. */
  readonly navigation: boolean;
}

/**
 * What a diagnostic says about a page document. It holds no cookie, token or id value, so it can
 * go into an error and the log as it is.
 */
export interface Fingerprint extends PageOrigin {
  readonly bytes: number;
  readonly jsonScripts: number;
  readonly sjsScripts: number;
  readonly found: readonly string[];
  readonly title: string | undefined;
}

export function fingerprintText(print: Fingerprint, ageMs?: number): string {
  const parts = [
    `source ${print.source}`,
    `HTTP ${print.status ?? "-"}`,
    `path ${print.path}`,
    `${print.bytes} B`,
    `JSON scripts ${print.jsonScripts}`,
    `data-sjs ${print.sjsScripts}`,
    `entries ${print.found.length === 0 ? "none" : print.found.join(",")}`,
    `navigation ${print.navigation ? "yes" : "no"}`,
    `title "${print.title ?? ""}"`,
    ...(ageMs === undefined ? [] : [`config age ${Math.round(ageMs / 60_000)} min`]),
  ];
  return `[${parts.join("; ")}]`;
}

export interface PageRead {
  readonly config: PageConfig | undefined;
  readonly fingerprint: Fingerprint;
}

export function readPage(
  scripts: PageScripts,
  origin: PageOrigin,
  randomId: () => string,
): PageRead {
  const { config, found } = parsePageConfig(scripts.json, randomId);
  return {
    config,
    fingerprint: {
      ...origin,
      bytes: scripts.bytes,
      jsonScripts: scripts.json.length,
      sjsScripts: scripts.sjs,
      found,
      title: scripts.title,
    },
  };
}
