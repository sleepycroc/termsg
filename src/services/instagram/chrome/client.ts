import { AdapterError } from "../../../core/errors.ts";
import type { Socket, SocketEvents } from "../realtime/socket.ts";
import {
  encodeFrame,
  FROM_HELPER,
  frameReader,
  jsonPayload,
  readJson,
  TO_HELPER,
  u32Payload,
  type Frame,
  type FrameType,
  type RequestHead,
  type SocketHead,
} from "./ipc.ts";
import { binaryMessage, deferredSocket, socketFrame } from "./socket.ts";
import { responseOf, type Stream, streamOf } from "./stream.ts";
import { HELPER_STOPPED_TEXT, helperError } from "./texts.ts";

/** A running helper process as the client sees it. */
export interface HelperProcess {
  readonly pid: number;
  write(bytes: Uint8Array): void;
  /** Closes the helper's stdin; it exits on EOF. */
  end(): void;
  readonly output: AsyncIterable<Uint8Array>;
  readonly exited: Promise<number>;
  kill(signal: "SIGKILL"): void;
}

/** Time as the client uses it; tests drive it by hand. */
export interface HelperClock {
  every(ms: number, tick: () => void): () => void;
  wait(ms: number): Promise<void>;
}

export interface HelperClient {
  request(head: RequestHead, body: Uint8Array, signal: AbortSignal | null): Promise<Response>;
  /** A WebSocket through the helper; a crash ends it with close 1006 and the stopped text. */
  socket(head: SocketHead, events: SocketEvents): Socket;
  /** Starts the helper and waits for its first `PONG`: the library loaded and the shim compiled. */
  ready(): Promise<void>;
  close(): Promise<void>;
}

export const PING_MS = 10_000;
export const MISSED_PONGS = 3;
export const SHUTDOWN_GRACE_MS = 2_000;
export const backoffMs = (failures: number): number =>
  Math.min(1_000 * 2 ** Math.max(0, failures - 1), 30_000);

interface Pending {
  reject(error: unknown): void;
  head(frame: Frame): void;
  stream: Stream | undefined;
}

interface Live {
  readonly proc: HelperProcess;
  readonly pending: Map<number, Pending>;
  readonly sockets: Map<number, SocketEvents>;
  readonly started: Promise<void>;
  missed: number;
}

const stopped = () => new AdapterError("network", HELPER_STOPPED_TEXT);

/**
 * termsg's side of the helper: one process, spawned lazily and pinged every 10 s. Three missed
 * pongs kill it; any exit that `close` did not ask for rejects every pending request as `network`
 * (never replayed, since a send must not repeat) and respawns it after a backoff of 1 s doubling to
 * 30 s. `close` sends `SHUTDOWN`, closes stdin and kills that PID only after 2 s.
 */
export function helperClient(deps: {
  readonly spawn: () => HelperProcess;
  readonly clock: HelperClock;
}): HelperClient {
  let live: Live | undefined;
  let failures = 0;
  let closing = false;
  let nextId = 1;
  let stopPing: (() => void) | undefined;

  const send = (l: Live, type: FrameType, id: number, payload?: Uint8Array) =>
    l.proc.write(encodeFrame(type, id, payload));

  const dispatch = (
    l: Live,
    frame: Frame,
    started: { resolve(): void; reject(e: unknown): void },
  ) => {
    if (frame.type === FROM_HELPER.pong) {
      l.missed = 0;
      failures = 0;
      started.resolve();
      return;
    }
    if (frame.id === 0 && frame.type === FROM_HELPER.err) {
      const value = readJson(frame.payload);
      const message =
        typeof value === "object" && value !== null && "message" in value
          ? String(value.message)
          : "unknown";
      started.reject(helperError(message));
      return;
    }
    const socket = l.sockets.get(frame.id);
    if (socket !== undefined) return socketFrame(l.sockets, frame, socket);
    const pending = l.pending.get(frame.id);
    if (pending === undefined) return;
    if (frame.type === FROM_HELPER.resHead) pending.head(frame);
    else if (frame.type === FROM_HELPER.resChunk) pending.stream?.chunk(frame.payload);
    else if (frame.type === FROM_HELPER.resEnd) {
      l.pending.delete(frame.id);
      pending.stream?.end();
    } else if (frame.type === FROM_HELPER.err) {
      l.pending.delete(frame.id);
      const value = readJson(frame.payload);
      const error = new Error(`Chrome network error: ${JSON.stringify(value)}`);
      if (pending.stream === undefined) pending.reject(error);
      else pending.stream.fail(error);
    }
  };

  const spawn = (): Live => {
    let proc: HelperProcess;
    try {
      proc = deps.spawn();
    } catch (error) {
      throw helperError(error instanceof Error ? error.message : String(error), { cause: error });
    }
    const started = Promise.withResolvers<void>();
    started.promise.catch(() => undefined);
    const l: Live = {
      proc,
      pending: new Map(),
      sockets: new Map(),
      started: started.promise,
      missed: 0,
    };
    send(l, TO_HELPER.ping, 0);
    const read = frameReader();
    void (async () => {
      try {
        for await (const chunk of proc.output) for (const f of read(chunk)) dispatch(l, f, started);
      } catch (error) {
        proc.kill("SIGKILL");
        started.reject(helperError(error instanceof Error ? error.message : String(error)));
      }
    })();
    void proc.exited.then((code) => {
      started.reject(helperError(`exited with code ${code}`));
      for (const pending of l.pending.values()) {
        if (pending.stream === undefined) pending.reject(stopped());
        else pending.stream.fail(stopped());
      }
      l.pending.clear();
      const sockets = [...l.sockets.values()];
      l.sockets.clear();
      for (const socket of sockets) socket.close(1006, HELPER_STOPPED_TEXT);
      if (live !== l) return;
      live = undefined;
      if (closing) return;
      failures += 1;
      void deps.clock.wait(backoffMs(failures)).then(() => {
        if (!closing && live === undefined) live = spawn();
      });
    });
    stopPing ??= deps.clock.every(PING_MS, () => {
      const current = live;
      if (current === undefined) return;
      if (current.missed >= MISSED_PONGS) return current.proc.kill("SIGKILL");
      current.missed += 1;
      send(current, TO_HELPER.ping, 0);
    });
    return l;
  };

  const ensure = async (): Promise<Live> => {
    if (closing) throw stopped();
    if (live === undefined) {
      if (failures > 0) await deps.clock.wait(backoffMs(failures));
      live ??= spawn();
    }
    return live;
  };

  return {
    async ready() {
      const l = await ensure();
      await l.started;
    },
    socket(head, events) {
      const open =
        (l: Live) =>
        (inner: SocketEvents): Socket => {
          const id = nextId++;
          l.sockets.set(id, inner);
          send(l, TO_HELPER.wsOpen, id, jsonPayload(head));
          return {
            send(bytes) {
              if (l.sockets.has(id)) send(l, TO_HELPER.wsSend, id, binaryMessage(bytes));
            },
            close(code) {
              if (l.sockets.delete(id))
                send(l, TO_HELPER.wsClose, id, jsonPayload({ code, reason: "" }));
            },
          };
        };
      return deferredSocket(ensure().then(open), events);
    },
    async request(head, body, signal) {
      signal?.throwIfAborted();
      const l = await ensure();
      const id = nextId++;
      return new Promise<Response>((resolve, reject) => {
        const abort = () => {
          if (!l.pending.delete(id)) return;
          send(l, TO_HELPER.abort, id);
          if (pending.stream === undefined) reject(signal?.reason);
          else pending.stream.fail(signal?.reason);
        };
        const pending: Pending = {
          reject,
          stream: undefined,
          head(frame) {
            pending.stream = streamOf(
              (bytes) => send(l, TO_HELPER.credit, id, u32Payload(bytes)),
              () => {
                if (l.pending.delete(id)) send(l, TO_HELPER.abort, id);
              },
            );
            resolve(responseOf(readJson(frame.payload), pending.stream));
          },
        };
        l.pending.set(id, pending);
        signal?.addEventListener("abort", abort, { once: true });
        send(l, TO_HELPER.req, id, jsonPayload(head));
        if (body.length > 0) send(l, TO_HELPER.reqBody, id, body);
      });
    },
    async close() {
      closing = true;
      stopPing?.();
      const l = live;
      if (l === undefined) return;
      send(l, TO_HELPER.shutdown, 0);
      l.proc.end();
      const late = deps.clock.wait(SHUTDOWN_GRACE_MS).then(() => "late" as const);
      if ((await Promise.race([l.proc.exited, late])) === "late") l.proc.kill("SIGKILL");
      await l.proc.exited;
    },
  };
}
