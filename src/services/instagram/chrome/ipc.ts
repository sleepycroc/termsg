/**
 * The frames termsg and its Chrome network helper exchange over the helper's stdin and stdout:
 * `u32 length | u8 type | u32 id | payload`, big-endian, where `length` counts the type, the id
 * and the payload. Heads travel as JSON; bodies stay raw bytes.
 */
export const TO_HELPER = {
  req: 1,
  reqBody: 2,
  abort: 3,
  credit: 4,
  wsOpen: 5,
  /** `u8 flags | bytes`, the flags being `WS.binary` or `WS.text`. */
  wsSend: 6,
  wsClose: 7,
  ping: 8,
  shutdown: 9,
} as const;

export const FROM_HELPER = {
  resHead: 20,
  resChunk: 21,
  resEnd: 22,
  err: 23,
  wsUp: 24,
  /** One whole binary message. */
  wsMsg: 25,
  wsClosed: 26,
  pong: 27,
} as const;

export type FrameType =
  | (typeof TO_HELPER)[keyof typeof TO_HELPER]
  | (typeof FROM_HELPER)[keyof typeof FROM_HELPER];

/** How the helper writes a frame to termsg. */
export type Send = (type: FrameType, id: number, payload?: Uint8Array) => void;

export interface Frame {
  readonly type: number;
  readonly id: number;
  readonly payload: Uint8Array;
}

/** What `REQ` carries: the header list is already in wire order. */
export interface RequestHead {
  readonly method: string;
  readonly url: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly target: string;
  readonly bodyLength: number;
  /** The HTTP/2 stream weight, 1-256: Chrome's for the request kind, sent exclusive. */
  readonly weight: number;
}

/**
 * What `WS_OPEN` carries: the upgrade's headers in wire order and casing, and the full order curl
 * should write them in, its own `Host` and `Sec-WebSocket-Key` included.
 */
export interface SocketHead {
  readonly url: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly order: readonly string[];
  readonly target: string;
}

/** What `WS_CLOSE` and `WS_CLOSED` carry. */
export interface SocketClose {
  readonly code: number;
  readonly reason: string;
}

/** What `RES_HEAD` carries: the raw header lines of the final response, status line excluded. */
export interface ResponseHead {
  readonly status: number;
  readonly httpVersion: string;
  readonly headers: readonly string[];
}

export interface FrameError {
  readonly curlCode: number;
  readonly message: string;
}

const HEADER_BYTES = 9;
/** Larger than any chunk curl hands over and any 1 MiB request body. */
export const MAX_FRAME_BYTES = 4 * 1024 * 1024;

export function encodeFrame(type: FrameType, id: number, payload: Uint8Array = new Uint8Array(0)) {
  const frame = new Uint8Array(HEADER_BYTES + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, 5 + payload.length);
  view.setUint8(4, type);
  view.setUint32(5, id);
  frame.set(payload, HEADER_BYTES);
  return frame;
}

export const jsonPayload = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value));

export const u32Payload = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return bytes;
};

export const readU32 = (payload: Uint8Array): number =>
  payload.length < 4 ? 0 : new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0);

export const readJson = (payload: Uint8Array): unknown =>
  JSON.parse(new TextDecoder().decode(payload));

/** Splits a byte stream into frames, whatever the chunk boundaries; a frame over the cap throws. */
export function frameReader(): (chunk: Uint8Array) => Frame[] {
  let buffered = new Uint8Array(0);
  return (chunk) => {
    const joined = new Uint8Array(buffered.length + chunk.length);
    joined.set(buffered);
    joined.set(chunk, buffered.length);
    const frames: Frame[] = [];
    let at = 0;
    while (joined.length - at >= 4) {
      const view = new DataView(joined.buffer, joined.byteOffset + at);
      const length = view.getUint32(0);
      if (length < 5 || length > MAX_FRAME_BYTES) throw new Error(`bad frame length ${length}`);
      if (joined.length - at < 4 + length) break;
      frames.push({
        type: view.getUint8(4),
        id: view.getUint32(5),
        payload: joined.slice(at + HEADER_BYTES, at + 4 + length),
      });
      at += 4 + length;
    }
    buffered = joined.slice(at);
    return frames;
  };
}
