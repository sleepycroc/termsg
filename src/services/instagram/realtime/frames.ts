import { assertNever } from "../../../core/types.ts";

/**
 * The binary frames of Meta's web gateway ("DGW") socket. Every number is little-endian; a frame
 * with a body carries its length as 3 bytes after the type and stream id.
 */
export const FRAME = {
  drain: 3,
  deauth: 4,
  ping: 9,
  pong: 10,
  ack: 12,
  data: 13,
  end: 14,
  establish: 15,
  endWithReason: 16,
  extendedData: 17,
} as const;

/** The top bit of a data frame's ack id asks the receiver to acknowledge it. */
const ACK_REQUESTED = 0x8000;

export type DgwFrame =
  | { readonly kind: "ping" | "pong" | "deauth" | "drain" }
  | { readonly kind: "establish"; readonly stream: number; readonly params: string }
  | {
      readonly kind: "data";
      readonly stream: number;
      readonly ackId: number;
      readonly needsAck: boolean;
      readonly payload: string;
    }
  | { readonly kind: "ack"; readonly stream: number; readonly ackId: number }
  | { readonly kind: "end"; readonly stream: number }
  | { readonly kind: "unknown"; readonly type: number };

const text = new TextEncoder();
const utf8 = new TextDecoder();

function header(type: number, stream: number, length: number): number[] {
  return [type, stream & 0xff, stream >> 8, length & 0xff, (length >> 8) & 0xff, length >> 16];
}

export function encodeFrame(frame: DgwFrame): Uint8Array<ArrayBuffer> {
  switch (frame.kind) {
    case "ping":
      return Uint8Array.of(FRAME.ping);
    case "pong":
      return Uint8Array.of(FRAME.pong);
    case "deauth":
      return Uint8Array.of(FRAME.deauth);
    case "drain":
      return Uint8Array.of(FRAME.drain, 1, 0, 0, 0);
    case "end":
      return Uint8Array.of(FRAME.end, frame.stream & 0xff, frame.stream >> 8);
    case "ack":
      return Uint8Array.of(
        ...header(FRAME.ack, frame.stream, 2),
        frame.ackId & 0xff,
        frame.ackId >> 8,
      );
    case "establish": {
      const body = text.encode(frame.params);
      return Uint8Array.of(...header(FRAME.establish, frame.stream, body.length), ...body);
    }
    case "data": {
      const body = text.encode(frame.payload);
      const id = (frame.ackId & 0x7fff) | (frame.needsAck ? ACK_REQUESTED : 0);
      return Uint8Array.of(
        ...header(FRAME.data, frame.stream, body.length + 2),
        id & 0xff,
        id >> 8,
        ...body,
      );
    }
    case "unknown":
      return Uint8Array.of(frame.type);
    default:
      return assertNever(frame);
  }
}

export function joinFrames(frames: readonly DgwFrame[]): Uint8Array<ArrayBuffer> {
  const parts = frames.map(encodeFrame);
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const u16 = (bytes: Uint8Array, at: number): number =>
  (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const u24 = (bytes: Uint8Array, at: number): number =>
  u16(bytes, at) | ((bytes[at + 2] ?? 0) << 16);

export class FrameError extends Error {
  override readonly name = "FrameError";
}

function decodeOne(bytes: Uint8Array): { readonly frame: DgwFrame; readonly size: number } {
  const type = bytes[0] ?? 0;
  const need = (size: number): void => {
    if (bytes.length < size) throw new FrameError(`frame type ${type} is cut short`);
  };
  switch (type) {
    case FRAME.ping:
      return { frame: { kind: "ping" }, size: 1 };
    case FRAME.pong:
      return { frame: { kind: "pong" }, size: 1 };
    case FRAME.deauth:
      return { frame: { kind: "deauth" }, size: 1 };
    case FRAME.drain:
      need(4);
      return { frame: { kind: "drain" }, size: 4 + u24(bytes, 1) };
    case FRAME.end:
      need(3);
      return { frame: { kind: "end", stream: u16(bytes, 1) }, size: 3 };
    case FRAME.ack:
    case FRAME.data:
    case FRAME.extendedData:
    case FRAME.establish:
    case FRAME.endWithReason:
      break;
    default:
      return { frame: { kind: "unknown", type }, size: bytes.length };
  }
  need(6);
  const stream = u16(bytes, 1);
  const size = 6 + u24(bytes, 3);
  need(size);
  const body = bytes.subarray(6, size);
  switch (type) {
    case FRAME.ack:
      return { frame: { kind: "ack", stream, ackId: u16(body, 0) }, size };
    case FRAME.establish:
      return { frame: { kind: "establish", stream, params: utf8.decode(body) }, size };
    case FRAME.endWithReason:
      return { frame: { kind: "end", stream }, size };
    case FRAME.data:
    case FRAME.extendedData: {
      const id = u16(body, 0);
      const skip = type === FRAME.extendedData ? 3 : 2;
      const payload = utf8.decode(body.subarray(skip));
      const needsAck = (id & ACK_REQUESTED) !== 0;
      return { frame: { kind: "data", stream, ackId: id & 0x7fff, needsAck, payload }, size };
    }
    default:
      return assertNever(type);
  }
}

/** Every frame in one WebSocket message; an unknown type ends the message. */
export function decodeFrames(bytes: Uint8Array): readonly DgwFrame[] {
  const frames: DgwFrame[] = [];
  let rest = bytes;
  while (rest.length > 0) {
    const { frame, size } = decodeOne(rest);
    frames.push(frame);
    rest = rest.subarray(size);
  }
  return frames;
}
