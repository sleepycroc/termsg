import type { Fetch } from "../api.ts";
import type { HelperClient } from "./client.ts";
import { orderedHeaders, streamWeight } from "./templates.ts";

/** Request bodies are buffered whole; GraphQL forms stay far below this. */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * The `Fetch` of a web session over the Chrome helper, as `target`. It never falls back to another
 * transport. Redirects are the caller's: `redirect: "follow"` is a programming error.
 */
export function chromeFetch(client: HelperClient, target: string): Fetch {
  return async (request) => {
    if (request.redirect !== "manual") {
      throw new TypeError(`the Chrome network needs redirect: "manual", not "${request.redirect}"`);
    }
    const body = new Uint8Array(await request.arrayBuffer());
    if (body.length > MAX_BODY_BYTES) {
      throw new RangeError(`a request body of ${body.length} bytes is over 1 MiB`);
    }
    const headers = orderedHeaders(request.headers, request.method, body.length);
    const head = {
      method: request.method,
      url: request.url,
      headers,
      target,
      bodyLength: body.length,
      weight: streamWeight(request.headers),
    };
    return client.request(head, body, request.signal);
  };
}
