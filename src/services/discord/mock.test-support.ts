import type { ServerWebSocket } from "bun";
import type { DiscordEndpoints } from "./adapter.ts";
import { realRemoteAuthTimers } from "./remote-auth.ts";

export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly authorization: string | null;
  readonly body: unknown;
}

export type Route = (request: RecordedRequest) => Response;

export interface ReceivedFrame {
  readonly path: string;
  readonly op: number;
  readonly d: unknown;
}

interface SocketData {
  readonly path: string;
  readonly host: string;
}

const WAIT_MS = 2000;

export const ME = { id: "100", username: "me", global_name: "Me" };

export function json(body: unknown, init: ResponseInit = {}): Response {
  return Response.json(body, init);
}

function readFrame(raw: string, path: string): ReceivedFrame {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) throw new Error(`mock gateway got ${raw}`);
  const op: unknown = Reflect.get(parsed, "op");
  if (typeof op !== "number") throw new Error(`mock gateway got a frame without op: ${raw}`);
  return { path, op, d: Reflect.get(parsed, "d") };
}

/** A local Discord stand-in: REST routes keyed by `METHOD /path`, plus a scripted gateway. */
export function startMockDiscord(routes: Readonly<Record<string, Route>>) {
  const requests: RecordedRequest[] = [];
  const frames: ReceivedFrame[] = [];
  const connections: string[] = [];
  const sockets = new Set<ServerWebSocket<SocketData>>();
  const watchers = new Set<() => void>();
  const gateway = { heartbeatInterval: 60_000, ackHeartbeats: true, identifyCloseCode: 0 };
  let seq = 0;

  const notify = () => {
    for (const watch of watchers) watch();
  };

  const sendDispatch = (ws: ServerWebSocket<SocketData>, t: string, d: unknown) => {
    seq += 1;
    ws.send(JSON.stringify({ op: 0, t, s: seq, d }));
  };

  const server = Bun.serve<SocketData>({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/gateway" || url.pathname === "/resume") {
        if (srv.upgrade(req, { data: { path: url.pathname, host: url.host } })) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }
      const path = url.pathname.replace(/^\/api\/v10/, "");
      const raw = await req.text();
      const recorded: RecordedRequest = {
        method: req.method,
        path,
        query: url.searchParams,
        authorization: req.headers.get("authorization"),
        body: raw === "" ? undefined : JSON.parse(raw),
      };
      requests.push(recorded);
      notify();
      if (path === "/gateway") return json({ url: `ws://${url.host}/gateway` });
      const route = routes[`${req.method} ${path}`];
      return route === undefined
        ? json({ message: "Unknown route" }, { status: 404 })
        : route(recorded);
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        connections.push(ws.data.path);
        ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: gateway.heartbeatInterval } }));
        notify();
      },
      message(ws, raw) {
        const frame = readFrame(String(raw), ws.data.path);
        frames.push(frame);
        if (frame.op === 1 && gateway.ackHeartbeats) ws.send(JSON.stringify({ op: 11 }));
        if (frame.op === 2 && gateway.identifyCloseCode !== 0) ws.close(gateway.identifyCloseCode);
        else if (frame.op === 2) {
          const resumeUrl = `ws://${ws.data.host}/resume`;
          sendDispatch(ws, "READY", {
            session_id: "session-1",
            resume_gateway_url: resumeUrl,
            user: ME,
          });
        }
        if (frame.op === 6) sendDispatch(ws, "RESUMED", null);
        notify();
      },
      close(ws) {
        sockets.delete(ws);
        notify();
      },
    },
  });

  const until = <T>(what: string, check: () => T | undefined): Promise<T> =>
    new Promise((resolve, reject) => {
      const watch = () => {
        const found = check();
        if (found === undefined) return;
        watchers.delete(watch);
        clearTimeout(timer);
        resolve(found);
      };
      const timer = setTimeout(() => {
        watchers.delete(watch);
        reject(new Error(`mock Discord: timed out waiting for ${what}`));
      }, WAIT_MS);
      watchers.add(watch);
      watch();
    });

  return {
    requests,
    connections,
    gateway,
    endpoints(sleeps: number[] = []): DiscordEndpoints {
      return {
        apiBaseUrl: `http://localhost:${server.port}/api/v10`,
        timing: {
          now: () => Date.now(),
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
        jitter: () => 0,
        // Nothing listens on port 9: a test that never logs in by QR never reaches Discord.
        remoteAuth: {
          gatewayUrl: "ws://127.0.0.1:9/",
          loginUrl: "http://127.0.0.1:9/",
          timers: realRemoteAuthTimers,
        },
      };
    },
    frames: (what: string, match: (frame: ReceivedFrame) => boolean, count = 1) =>
      until(what, () => {
        const found = frames.filter(match);
        return found.length >= count ? found.slice(0, count) : undefined;
      }),
    connectionCount: (count: number) =>
      until(`${count} gateway connections`, () =>
        connections.length >= count ? connections : undefined,
      ),
    openSockets: (count: number) =>
      until(`${count} open gateway sockets`, () => (sockets.size === count ? true : undefined)),
    dispatch(t: string, d: unknown) {
      for (const ws of sockets) sendDispatch(ws, t, d);
    },
    send(frame: object) {
      for (const ws of sockets) ws.send(JSON.stringify(frame));
    },
    closeSockets(code: number) {
      for (const ws of sockets) ws.close(code, "mock close");
    },
    stop: () => server.stop(true),
  };
}

export type MockDiscord = ReturnType<typeof startMockDiscord>;
