import { redact } from "../failure.ts";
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

/**
 * Whether a page is worth a log line: one without the viewer or a token. A complete page is the
 * normal case, and logging it would only add noise (during a connect the log is the screen).
 */
export function notable(print: Fingerprint): boolean {
  const has = (name: string) => print.found.includes(name);
  return !has("PolarisViewer") || !has("LSD") || !(has("DTSGInitData") || has("DTSGInitialData"));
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

const SHORTEST_LOGGED_SECRET = 8;

/**
 * A log line with the session's secrets redacted. Values shorter than 8 characters (a cookie set to
 * `1`, a numeric user id) are left alone: they guard nothing and would garble the counts.
 */
export const logLine = (text: string, secrets: readonly string[]): string =>
  redact(
    text,
    secrets.filter((secret) => secret.length >= SHORTEST_LOGGED_SECRET),
  );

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
