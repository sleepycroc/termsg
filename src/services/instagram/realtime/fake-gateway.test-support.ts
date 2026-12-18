import type { Server, ServerWebSocket } from "bun";
import { decodeFrames, joinFrames, type DgwFrame } from "./frames.ts";

/**
 * A fake of the realtime gateway on 127.0.0.1, written from our reading of the protocol: it
 * proves that termsg speaks that reading, not that Instagram behaves this way. Its frames carry
 * real protobuf, encoded here independently of termsg's decoder.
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
  /** Sends an `LSResponse` with these operations on the stream, asking for an ack with `ackId`. */
  respond(operations: readonly Uint8Array[], ackId?: number): void;
  drop(): void;
  stop(): Promise<void>;
}

const varint = (value: bigint): number[] => {
  const out: number[] = [];
  let rest = value;
  do {
    const low = Number(rest & 0x7fn);
    rest >>= 7n;
    out.push(rest === 0n ? low : low | 0x80);
  } while (rest !== 0n);
  return out;
};
const text = new TextEncoder();
const lengthField = (number: number, body: Uint8Array): number[] => [
  ...varint(BigInt((number << 3) | 2)),
  ...varint(BigInt(body.length)),
  ...body,
];
const varintField = (number: number, value: bigint): number[] => [
  ...varint(BigInt(number << 3)),
  ...varint(value),
];

/** An `Operation` holding one of its oneof members, by field number. */
export const operation = {
  subscribe: (seq: bigint) =>
    Uint8Array.from(
      lengthField(
        1,
        Uint8Array.from([...varintField(1, 95n), ...varintField(2, seq), ...varintField(3, seq)]),
      ),
    ),
  resnapshot: (message: string) =>
    Uint8Array.from(
      lengthField(
        2,
        Uint8Array.from([...lengthField(2, text.encode(message)), ...varintField(3, 1n)]),
      ),
    ),
  delta: (json: string) =>
    Uint8Array.from(
      lengthField(
        3,
        Uint8Array.from([...varintField(1, 95n), ...lengthField(2, text.encode(json))]),
      ),
    ),
  noop: () => Uint8Array.from(lengthField(4, new Uint8Array())),
  failure: (message: string) =>
    Uint8Array.from(
      lengthField(
        5,
        Uint8Array.from([...varintField(1, 95n), ...lengthField(2, text.encode(message))]),
      ),
    ),
};

/** The JSON envelope of a data frame around a base64 `LSResponse` (operations are field 2). */
export function envelope(
  operations: readonly Uint8Array[],
  requestId: number | null = null,
): string {
  return JSON.stringify({ request_id: requestId, payload: lsResponse(operations).toBase64() });
}

export function lsResponse(operations: readonly Uint8Array[]): Uint8Array {
  return Uint8Array.from(operations.flatMap((op) => lengthField(2, op)));
}

export function startFakeGateway(subscribedSeq = 500n): FakeGateway {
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
  const data = (payload: string, ackId: number): DgwFrame => ({
    kind: "data",
    stream: 0,
    ackId,
    needsAck: true,
    payload,
  });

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
    respond: (operations, ackId = 7) => sendTo(current, [data(envelope(operations), ackId)]),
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
          data(envelope([operation.subscribe(subscribedSeq)], 4), 1),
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
      state.upgrades.push({ query: new URL(request.url).searchParams, headers: request.headers });
      note("upgrade");
      if (state.mode === "unauthorized" || state.mode === "refuse") {
        note("refused");
        return new Response("no", { status: state.mode === "unauthorized" ? 401 : 503 });
      }
      return srv.upgrade(request) ? undefined : new Response("upgrade failed", { status: 400 });
    },
    websocket: {
      open(socket) {
        current = socket;
        if (state.mode === "close-4003") socket.close(4003, "unauthorized");
      },
      message(socket, message) {
        if (typeof message === "string") return;
        for (const frame of decodeFrames(new Uint8Array(message))) onFrame(socket, frame);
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
  readonly seq?: bigint;
}

export function messageEntry(message: PushedMessage): Readonly<Record<string, unknown>> {
  return {
    __typename: "SlideUQPPNewMessage",
    uq_seq_id: String(message.seq ?? 501n),
    thread_fbid: message.threadKey,
    message: {
      message_id: message.messageId,
      sender_fbid: message.senderId,
      thread_fbid: message.threadKey,
      text_body: message.text,
      timestamp_ms: String(message.ms),
      content_type: "TEXT",
    },
  };
}

/** A mailbox delta (JSON) carrying one new text message. */
export function messageDelta(message: PushedMessage): string {
  return JSON.stringify([{ data: { slide_delta_processor: [messageEntry(message)] } }]);
}

/** A logged-in web inbox page carrying the config entries the socket and the mailbox query need. */
export function inboxPage(): string {
  const entries = [
    '["DGWWebConfig",[],{"appId":"936619743392459","appVersion":"0","dgwVersion":"2"},6113]',
    '["IGDMqttWebDeviceID",[],{"clientId":"device-qa-1"},6000]',
    '["PolarisViewer",[],{"data":{"fbid":"17841400000000111","username":"owner.ig"},"id":"111"},7001]',
    '["LSD",[],{"token":"lsd-qa"},323]',
    '["DTSGInitData",[],{"token":"dtsg-qa","async_get_token":"x"},258]',
    '["CurrentUserInitialData",[],{"APP_ID":"936619743392459","USER_ID":"111","NON_FACEBOOK_USER_ID":"17841400000000111","IG_USER_EIMU":"9111"},270]',
  ];
  return `<!doctype html><script>require([${entries.join(",")}]);</script>`;
}

/** The mailbox query's answer, with the anti-JSON prefix the web API puts in front. */
export function mailboxAnswer(seq: bigint): string {
  const data = {
    get_slide_mailbox_for_iris_subscription: { iris_inactive_subscription_uq_seq_id: String(seq) },
  };
  return `for (;;);${JSON.stringify({ data })}`;
}
