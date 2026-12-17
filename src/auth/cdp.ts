/** Event parameters as the Chrome DevTools Protocol sends them. */
export type CdpParams = Readonly<Record<string, unknown>>;

/**
 * One attached target (a page) of a flat CDP connection: commands carry its `sessionId`, and only
 * its events reach `on` (https://chromedevtools.github.io/devtools-protocol/tot/Target/#method-attachToTarget).
 */
export interface CdpSession {
  call(method: string, params?: CdpParams): Promise<unknown>;
  /** Calls `listener` with each `method` event of this session until the returned call. */
  on(method: string, listener: (params: CdpParams) => void): () => void;
}

export const isRecord = (value: unknown): value is CdpParams =>
  typeof value === "object" && value !== null && !Array.isArray(value);

interface Listener {
  readonly sessionId: string;
  readonly method: string;
  readonly listener: (params: CdpParams) => void;
}

/** A CDP client on the browser websocket; browser-level events go to `onEvent`. */
export class Cdp {
  private nextId = 1;
  private readonly pending = new Map<number, PromiseWithResolvers<unknown>>();
  private readonly listeners = new Set<Listener>();

  constructor(
    private readonly ws: WebSocket,
    onEvent: (method: string, params: CdpParams) => void,
  ) {
    ws.addEventListener("message", (event) => {
      const message: unknown = JSON.parse(String(event.data));
      if (!isRecord(message)) return;
      const { id, method, params, result, error, sessionId } = message;
      const call = typeof id === "number" ? this.pending.get(id) : undefined;
      if (call !== undefined && typeof id === "number") {
        this.pending.delete(id);
        if (error === undefined) call.resolve(result);
        else call.reject(new Error(`CDP ${JSON.stringify(error)}`));
      } else if (typeof method === "string" && typeof sessionId === "string") {
        for (const entry of this.listeners) {
          if (entry.sessionId === sessionId && entry.method === method) {
            entry.listener(isRecord(params) ? params : {});
          }
        }
      } else if (typeof method === "string") {
        onEvent(method, isRecord(params) ? params : {});
      }
    });
  }

  call(method: string, params: CdpParams = {}, sessionId?: string): Promise<unknown> {
    const id = this.nextId++;
    const call = Promise.withResolvers<unknown>();
    this.pending.set(id, call);
    this.ws.send(
      JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }),
    );
    return call.promise;
  }

  session(sessionId: string): CdpSession {
    return {
      call: (method, params) => this.call(method, params, sessionId),
      on: (method, listener) => {
        const entry = { sessionId, method, listener };
        this.listeners.add(entry);
        return () => this.listeners.delete(entry);
      },
    };
  }

  close(): void {
    this.ws.close();
  }
}

export function openSocket(url: string): Promise<WebSocket> {
  const ws = new WebSocket(url);
  return new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(ws), { once: true });
    ws.addEventListener("error", () => reject(new Error("the DevTools socket failed")), {
      once: true,
    });
  });
}
