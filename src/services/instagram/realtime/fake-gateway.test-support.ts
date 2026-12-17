import type { Server, ServerWebSocket } from "bun";
import { decodeFrames, joinFrames, type DgwFrame } from "./frames.ts";

/**
 * A fake of the realtime gateway on 127.0.0.1, written from our reading of the protocol: it
 * proves that termsg speaks that reading, not that Instagram behaves this way.
 */
export type GatewayMode = "accept" | "refuse" | "unauthorized" | "close-4003";

export interface Upgrade {
  readonly query: URLSearchParams;
  readonly headers: Headers;
}

export type GatewayEvent = "upgrade" | "sync" | "ping" | "ack" | "pong" | "closed" | "refused";

export interface FakeGateway {
  readonly url: string;
  readonly upgrades: Upgrade[];
  readonly syncRequests: string[];
  readonly acks: number[];
  mode: GatewayMode;
  answerPings: boolean;
  count(event: GatewayEvent): number;
  /** Resolves once `event` has happened `times` times in total. */
  reached(event: GatewayEvent, times: number): Promise<void>;
  send(...frames: DgwFrame[]): void;
  /** Pushes an update on the inbox stream, asking for an ack with `ackId`. */
  push(payload: string, ackId?: number): void;
  drop(): void;
  stop(): Promise<void>;
}

export function startFakeGateway(): FakeGateway {
  const counts = new Map<GatewayEvent, number>();
  let waiters: {
    readonly event: GatewayEvent;
    readonly times: number;
    readonly done: () => void;
  }[] = [];
  const note = (event: GatewayEvent): void => {
    counts.set(event, (counts.get(event) ?? 0) + 1);
    const due = waiters.filter((w) => w.event === event && (counts.get(event) ?? 0) >= w.times);
    waiters = waiters.filter((w) => !due.includes(w));
    for (const waiter of due) waiter.done();
  };
  let current: ServerWebSocket | undefined;
  const sendTo = (socket: ServerWebSocket | undefined, frames: DgwFrame[]): void => {
    socket?.sendBinary(joinFrames(frames));
  };

  const state: Omit<FakeGateway, "url" | "stop"> = {
    upgrades: [],
    syncRequests: [],
    acks: [],
    mode: "accept",
    answerPings: true,
    count: (event) => counts.get(event) ?? 0,
    reached: (event, times) =>
      (counts.get(event) ?? 0) >= times
        ? Promise.resolve()
        : new Promise((done) => waiters.push({ event, times, done })),
    send: (...frames) => sendTo(current, frames),
    push: (payload, ackId = 7) =>
      sendTo(current, [{ kind: "data", stream: 0, ackId, needsAck: true, payload }]),
    drop: () => current?.close(1011, "fake drop"),
  };

  const onFrame = (socket: ServerWebSocket, frame: DgwFrame): void => {
    switch (frame.kind) {
      case "ping":
        note("ping");
        if (state.answerPings) sendTo(socket, [{ kind: "pong" }]);
        return;
      case "pong":
        note("pong");
        return;
      case "ack":
        state.acks.push(frame.ackId);
        note("ack");
        return;
      case "data":
        state.syncRequests.push(frame.payload);
        note("sync");
        sendTo(socket, [
          { kind: "establish", stream: 0, params: '{"code":200}' },
          { kind: "ack", stream: 0, ackId: frame.ackId },
          {
            kind: "data",
            stream: 0,
            ackId: 0,
            needsAck: false,
            payload: JSON.stringify({ request_id: 1, payload: '{"name":null,"step":[1]}', sp: [] }),
          },
        ]);
        return;
      case "deauth":
      case "drain":
      case "end":
      case "establish":
      case "unknown":
        return;
    }
  };

  const server: Server<undefined> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, srv) {
      const url = new URL(request.url);
      state.upgrades.push({ query: url.searchParams, headers: request.headers });
      note("upgrade");
      if (state.mode === "unauthorized") {
        note("refused");
        return new Response("unauthorized", { status: 401 });
      }
      if (state.mode === "refuse") {
        note("refused");
        return new Response("unavailable", { status: 503 });
      }
      return srv.upgrade(request) ? undefined : new Response("upgrade failed", { status: 400 });
    },
    websocket: {
      open(socket) {
        current = socket;
        if (state.mode === "close-4003") socket.close(4003, "unauthorized");
      },
      message(socket, data) {
        if (typeof data === "string") return;
        for (const frame of decodeFrames(new Uint8Array(data))) onFrame(socket, frame);
      },
      close(socket) {
        if (current === socket) current = undefined;
        note("closed");
      },
    },
  });

  return Object.assign(state, {
    url: `ws://127.0.0.1:${server.port}/ws/lightspeed`,
    stop: () => server.stop(true),
  });
}

export interface PushedMessage {
  readonly threadKey: string;
  readonly messageId: string;
  readonly senderId: string;
  readonly ms: number;
  readonly text: string;
}

/** An update that inserts one message; the timestamp travels through a store and a load. */
export function messageUpdate(message: PushedMessage): string {
  const args: unknown[] = Array.from({ length: 12 }, () => null);
  args[0] = message.text;
  args[3] = [19, message.threadKey];
  args[5] = [2, 0];
  args[8] = message.messageId;
  args[10] = [19, message.senderId];
  const step = [1, [3, 0, [19, String(message.ms)]], [5, "insertMessage", ...args]];
  return JSON.stringify({ payload: JSON.stringify({ name: null, step }), sp: ["insertMessage"] });
}

/** A logged-in web inbox page carrying the config entries the socket needs. */
export function inboxPage(): string {
  const entries = [
    '["DGWWebConfig",[],{"appId":"936619743392459","appVersion":"0","dgwVersion":"2"},6113]',
    '["LSPlatformMessengerSyncParams",[],{"mailbox":"{\\"mailbox_sync\\":1}"},7001]',
    '["IGDMqttWebDeviceID",[],{"clientID":"device-qa-1"},6000]',
  ];
  const preloader =
    '{"preloaderID":"adp_LSPlatformGraphQLLightspeedRequestQuery_1","variables":{"requestPayload":"{\\"database\\":1,\\"version\\":9234001234567890}"}}';
  return `<!doctype html><script>require([${entries.join(",")}]);</script><script>${preloader}</script>`;
}
