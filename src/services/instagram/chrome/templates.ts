import expected from "./expected-client.json";
import { unknownHeaderError } from "./texts.ts";

export const ACCEPT_ENCODING = "gzip, deflate, br, zstd";

/** The headers a request kind sends after the pseudo-headers, in Chrome's order. */
interface Template {
  readonly names: readonly string[];
  /** Set here, not by the caller: Chrome's `priority` for the kind. */
  readonly priority: string;
  /** Chrome's HTTP/2 stream weight for the kind (the HEADERS byte plus one). */
  readonly weight: number;
}

/**
 * Keyed by `sec-fetch-mode`: `navigate` is a document load, `cors` a GraphQL `fetch`. Names, order
 * and weight come from the reviewed fingerprint proof (#88 D13): headless Aside's runs, recorded by
 * `bun scripts/fingerprint/record.ts` into `expected-client.json`.
 */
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
 * Chrome 159's WebSocket upgrade over HTTP/1.1, names in wire order and casing (headless Aside,
 * 20 runs, all identical; #88 PR-C). curl writes `Host`, `Sec-WebSocket-Key` and, with
 * `CURLWS_PERMESSAGE_DEFLATE`, Chrome's `Sec-WebSocket-Extensions` itself, and adds `Connection`,
 * `Upgrade` and `Sec-WebSocket-Version`.
 */
export const WEBSOCKET_TEMPLATE: readonly string[] = [
  "Host",
  "Connection",
  "Pragma",
  "Cache-Control",
  "User-Agent",
  "Upgrade",
  "Origin",
  "Sec-WebSocket-Version",
  "Accept-Encoding",
  "Accept-Language",
  "Cookie",
  "Sec-WebSocket-Key",
  "Sec-WebSocket-Extensions",
];
const CURL_WRITES = new Set([
  "sec-websocket-extensions",
  "host",
  "connection",
  "upgrade",
  "sec-websocket-version",
  "sec-websocket-key",
]);

/**
 * A WebSocket upgrade's headers in the template's order and casing, and the full order for curl's
 * `CURLOPT_HTTPHEADER_ORDER`. A header the template does not name, or one curl writes itself, is an
 * error.
 */
export function upgradeOrder(headers: readonly (readonly [string, string])[]): {
  headers: [string, string][];
  order: string[];
} {
  const values = new Map(headers.map(([name, value]) => [name.toLowerCase(), value]));
  for (const name of values.keys()) {
    const known = WEBSOCKET_TEMPLATE.some((template) => template.toLowerCase() === name);
    if (!known || CURL_WRITES.has(name)) throw unknownHeaderError(name);
  }
  return {
    headers: WEBSOCKET_TEMPLATE.flatMap((name): [string, string][] => {
      const value = values.get(name.toLowerCase());
      return value === undefined ? [] : [[name, value]];
    }),
    order: [...WEBSOCKET_TEMPLATE],
  };
}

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
