import expected from "./expected-client.json";
import { unknownHeaderError } from "./texts.ts";

/**
 * Where the templates come from: the reviewed fingerprint proof (#88 D13), names and order only,
 * from headless Aside's runs (`bun scripts/fingerprint/record.ts`).
 */
export const TEMPLATE_RECORD = expected.record;

export const ACCEPT_ENCODING = "gzip, deflate, br, zstd";

/** The headers a request kind sends after the pseudo-headers, in Chrome's order. */
interface Template {
  readonly names: readonly string[];
  /** Set here, not by the caller: Chrome's `priority` for the kind. */
  readonly priority: string;
  /** Chrome's HTTP/2 stream weight for the kind (the HEADERS byte plus one). */
  readonly weight: number;
}

/** Keyed by `sec-fetch-mode`: `navigate` is a document load, `cors` a GraphQL `fetch`. */
export const TEMPLATES: Readonly<Record<string, Template>> = {
  navigate: { ...expected.templates.navigate, priority: "u=0, i" },
  cors: { ...expected.templates.cors, priority: "u=1, i" },
};

function templateOf(headers: Headers): Template {
  const mode = headers.get("sec-fetch-mode") ?? "";
  const template = Object.hasOwn(TEMPLATES, mode) ? TEMPLATES[mode] : undefined;
  if (template === undefined) throw unknownHeaderError(`sec-fetch-mode ${mode || "(none)"}`);
  return template;
}

/** The HTTP/2 stream weight Chrome gives a request of this `sec-fetch-mode`. */
export const streamWeight = (headers: Headers): number => templateOf(headers).weight;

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
  const template = templateOf(headers);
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
