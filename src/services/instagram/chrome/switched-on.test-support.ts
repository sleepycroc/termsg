import type { AdapterError } from "../../../core/errors.ts";
import { bunSocket } from "../realtime/socket.ts";
import type { HelperClient } from "./client.ts";
import type { RequestHead, SocketHead } from "./ipc.ts";
import { netOver, type WebFetch } from "./net.ts";

/**
 * The switch on, with the real target choice, templates and web `Fetch` over a helper that hands
 * each request to `route` and each socket to Bun's WebSocket, and records what it was asked.
 */
export function switchedOn(route: (request: Request) => Promise<Response>) {
  const heads: RequestHead[] = [];
  const sockets: SocketHead[] = [];
  const calls = { open: 0, ready: 0 };
  let failReady: AdapterError | undefined;
  const helper: HelperClient = {
    async request(head, body) {
      heads.push(head);
      const headers = new Headers();
      for (const [name, value] of head.headers) {
        const before = headers.get(name);
        headers.set(name, before === null ? value : `${before}; ${value}`);
      }
      const init = { method: head.method, headers, redirect: "manual" as const };
      return route(
        new Request(
          head.url,
          body.length > 0 ? { ...init, body: Buffer.from(body).toString("latin1") } : init,
        ),
      );
    },
    socket(head, events) {
      sockets.push(head);
      return bunSocket(head.url, head.headers, events);
    },
    async ready() {
      calls.ready += 1;
      if (failReady !== undefined) throw failReady;
    },
    close: async () => undefined,
  };
  const webFetch: WebFetch = {
    kind: "chrome",
    open: () => {
      calls.open += 1;
      return netOver(helper);
    },
  };
  return {
    heads,
    sockets,
    calls,
    helper,
    webFetch,
    failWith: (error: AdapterError) => (failReady = error),
  };
}
