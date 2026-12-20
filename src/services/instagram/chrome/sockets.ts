import { ptr, type Pointer } from "bun:ffi";
import {
  CONNECT_ONLY_WS,
  CURLE_AGAIN,
  cString,
  HTTP_VERSION_1_1,
  INFO_RESPONSE_CODE,
  longOut,
  OPT,
  pointer,
  readWsFrame,
  WS,
  WS_PERMESSAGE_DEFLATE,
} from "./curl.ts";
import { FROM_HELPER, jsonPayload, MAX_FRAME_BYTES, type Send, type SocketHead } from "./ipc.ts";

type Returned = Pointer | bigint | null;

/** The libcurl calls the helper's WebSockets make (`Curl` has them all); tests give a fake. */
export interface SocketCurl {
  curl_multi_add_handle(multi: Pointer, easy: Pointer): number;
  curl_multi_remove_handle(multi: Pointer, easy: Pointer): number;
  curl_easy_init(): Returned;
  curl_easy_cleanup(easy: Pointer): void;
  curl_easy_impersonate(easy: Pointer, target: string, defaultHeaders: number): number;
  curl_easy_strerror(code: number): string | null;
  curl_slist_append(list: Pointer | null, line: Uint8Array): Returned;
  curl_slist_free_all(list: Pointer): void;
  curl_ws_recv(easy: Pointer, buffer: Pointer, length: number, got: Pointer, meta: Pointer): number;
  curl_ws_send(
    easy: Pointer,
    buffer: Pointer,
    length: number,
    sent: Pointer,
    fragmentSize: number,
    flags: number,
  ): number;
  termsg_setopt_long(easy: Pointer, option: number, value: number): number;
  termsg_setopt_ptr(easy: Pointer, option: number, value: Pointer | Uint8Array | null): number;
  termsg_getinfo(easy: Pointer, info: number, out: Pointer): number;
}

/** The helper's WebSockets on the engine's multi handle. */
export interface Sockets {
  open(id: number, head: SocketHead): void;
  send(id: number, flags: number, bytes: Uint8Array): void;
  close(id: number, code: number, reason: string): void;
  /** A finished transfer of the multi: whether it was a socket's upgrade (and is handled). */
  finished(easy: number, result: number): boolean;
  /** Flushes each live socket's unsent bytes and reads every frame curl holds. */
  tick(): void;
  size(): number;
  closeAll(): void;
}

const ERROR_BUFFER_BYTES = 256;
const RECV_BYTES = 64 * 1024;
/** A message must fit one `WS_MSG` frame. */
export const MAX_MESSAGE_BYTES = MAX_FRAME_BYTES - 64;
const ABNORMAL = 1006;
const NO_STATUS = 1005;
const TOO_BIG = 1009;

interface Outgoing {
  readonly bytes: Uint8Array;
  readonly flags: number;
  at: number;
}

interface Socket {
  readonly id: number;
  readonly easy: Pointer;
  readonly slist: Pointer | null;
  readonly errors: Uint8Array;
  live: boolean;
  parts: Uint8Array[];
  size: number;
  closing: Uint8Array[];
  outbox: Outgoing[];
}

const decoder = new TextDecoder();

/** curl's error buffer for a failed call, else its text for `code`. */
export function curlErrorText(curl: Pick<SocketCurl, "curl_easy_strerror">, errors: Uint8Array) {
  return (code: number): string => {
    const text = decoder.decode(errors).replace(/\0.*$/s, "");
    return text === "" ? (curl.curl_easy_strerror(code) ?? `curl error ${code}`) : text;
  };
}

/** A CLOSE frame's payload: the 2-byte code (1005 when absent) and its UTF-8 reason. */
export function closeOf(payload: Uint8Array): { readonly code: number; readonly reason: string } {
  if (payload.length < 2) return { code: NO_STATUS, reason: "" };
  return {
    code: (payload[0] ?? 0) * 256 + (payload[1] ?? 0),
    reason: decoder.decode(payload.slice(2)),
  };
}

const closePayload = (code: number, reason: string): Uint8Array => {
  const text = new TextEncoder().encode(reason).slice(0, 123);
  return Uint8Array.from([code >> 8, code & 0xff, ...text]);
};

/**
 * The upgrade runs as a multi transfer with `CONNECT_ONLY=2` over HTTP/1.1 without ALPS, offering
 * permessage-deflate as Chrome does (curl inflates and deflates the messages itself). Once it
 * completes with 101 the socket is live and its easy handle **stays in the multi**: a removed
 * handle answers `curl_ws_recv` with 43 and `curl_ws_send` with 1 (#88 D8 amendment). Each tick
 * then reads every frame curl holds (reassembling fragments; text messages are dropped) and retries
 * whatever a partial send left. The handle leaves the multi only when the socket closes.
 */
export function helperSockets(
  curl: SocketCurl,
  multi: Pointer,
  send: Send,
  options: { readonly caFile?: string },
): Sockets {
  const sockets = new Map<number, Socket>();
  const byEasy = new Map<number, Socket>();
  const buffer = new Uint8Array(RECV_BYTES);
  const got = new BigUint64Array(1);
  const meta = new BigUint64Array(1);
  const sent = new BigUint64Array(1);
  const empty = new Uint8Array(1);

  const drop = (s: Socket) => {
    curl.curl_multi_remove_handle(multi, s.easy);
    curl.curl_easy_cleanup(s.easy);
    if (s.slist !== null) curl.curl_slist_free_all(s.slist);
    sockets.delete(s.id);
    byEasy.delete(Number(s.easy));
  };
  const closed = (s: Socket, code: number, reason: string) => {
    drop(s);
    send(FROM_HELPER.wsClosed, s.id, jsonPayload({ code, reason }));
  };

  /** One `curl_ws_send` of what is left of `item`: curl's code, with `item.at` moved past what it took. */
  const write = (s: Socket, item: Outgoing): number => {
    const left = item.bytes.length - item.at;
    const view = left === 0 ? ptr(empty) : ptr(item.bytes, item.at);
    const code = curl.curl_ws_send(s.easy, view, left, ptr(sent), 0, item.flags);
    item.at += Number(sent[0]);
    return code;
  };
  /** Sends the outbox in order: a partial send goes on at once, `CURLE_AGAIN` waits for a tick. */
  const flush = (s: Socket) => {
    for (let item = s.outbox[0]; item !== undefined; item = s.outbox[0]) {
      const code = write(s, item);
      if (code === CURLE_AGAIN) return;
      if (code !== 0) return closed(s, ABNORMAL, curlErrorText(curl, s.errors)(code));
      if (item.at >= item.bytes.length) s.outbox.shift();
    }
  };

  const receive = (s: Socket) => {
    for (;;) {
      const code = curl.curl_ws_recv(s.easy, ptr(buffer), buffer.length, ptr(got), ptr(meta));
      if (code === CURLE_AGAIN) return;
      if (code !== 0) return closed(s, ABNORMAL, curlErrorText(curl, s.errors)(code));
      const frame = readWsFrame(meta);
      const chunk = buffer.slice(0, Number(got[0]));
      if ((frame.flags & WS.close) !== 0) {
        s.closing.push(chunk);
        if (frame.bytesLeft !== 0) continue;
        const end = closeOf(Buffer.concat(s.closing));
        return closed(s, end.code, end.reason);
      }
      if ((frame.flags & (WS.binary | WS.text)) === 0) continue;
      s.parts.push(chunk);
      s.size += chunk.length;
      if (s.size > MAX_MESSAGE_BYTES) return closed(s, TOO_BIG, "message too big");
      // A compressed chunk reports -1 bytes left: only 0 ends a frame.
      if (frame.bytesLeft !== 0 || (frame.flags & WS.cont) !== 0) continue;
      if ((frame.flags & WS.binary) !== 0) send(FROM_HELPER.wsMsg, s.id, Buffer.concat(s.parts));
      s.parts = [];
      s.size = 0;
    }
  };

  const configure = (s: Socket, head: SocketHead): number => {
    const { easy } = s;
    const codes = [
      curl.curl_easy_impersonate(easy, head.target, 0),
      curl.termsg_setopt_ptr(easy, OPT.errorBuffer, ptr(s.errors)),
      curl.termsg_setopt_ptr(easy, OPT.url, cString(head.url)),
      curl.termsg_setopt_ptr(easy, OPT.httpHeader, s.slist),
      curl.termsg_setopt_ptr(easy, OPT.httpHeaderOrder, cString(head.order.join(","))),
      curl.termsg_setopt_long(easy, OPT.connectOnly, CONNECT_ONLY_WS),
      curl.termsg_setopt_long(easy, OPT.httpVersion, HTTP_VERSION_1_1),
      curl.termsg_setopt_long(easy, OPT.sslEnableAlps, 0),
      curl.termsg_setopt_long(easy, OPT.wsOptions, WS_PERMESSAGE_DEFLATE),
      curl.termsg_setopt_long(easy, OPT.noSignal, 1),
      ...(options.caFile === undefined
        ? []
        : [curl.termsg_setopt_ptr(easy, OPT.caInfo, cString(options.caFile))]),
    ];
    return codes.find((code) => code !== 0) ?? 0;
  };

  return {
    open(id, head) {
      const easy = pointer(curl.curl_easy_init());
      if (easy === null) {
        send(
          FROM_HELPER.wsClosed,
          id,
          jsonPayload({ code: ABNORMAL, reason: "curl_easy_init failed" }),
        );
        return;
      }
      let slist: Pointer | null = null;
      for (const [name, value] of head.headers) {
        slist = pointer(curl.curl_slist_append(slist, cString(`${name}: ${value}`)));
      }
      const s: Socket = {
        id,
        easy,
        slist,
        errors: new Uint8Array(ERROR_BUFFER_BYTES),
        live: false,
        parts: [],
        size: 0,
        closing: [],
        outbox: [],
      };
      sockets.set(id, s);
      byEasy.set(Number(easy), s);
      const code = configure(s, head);
      if (code !== 0) return closed(s, ABNORMAL, curlErrorText(curl, s.errors)(code));
      curl.curl_multi_add_handle(multi, easy);
    },
    send(id, flags, bytes) {
      const s = sockets.get(id);
      if (s === undefined || !s.live) return;
      s.outbox.push({ bytes, flags, at: 0 });
      flush(s);
    },
    close(id, code, reason) {
      const s = sockets.get(id);
      if (s === undefined) return;
      if (s.live) write(s, { bytes: closePayload(code, reason), flags: WS.close, at: 0 });
      closed(s, code, reason);
    },
    finished(easy, result) {
      const s = byEasy.get(easy);
      if (s === undefined) return false;
      if (s.live) return true;
      const status = longOut();
      curl.termsg_getinfo(s.easy, INFO_RESPONSE_CODE, status.pointer);
      if (result === 0 && status.value() === 101) {
        s.live = true;
        send(FROM_HELPER.wsUp, s.id, jsonPayload({ status: 101 }));
      } else {
        const reason =
          status.value() > 0
            ? `upgrade HTTP ${status.value()}`
            : curlErrorText(curl, s.errors)(result);
        closed(s, ABNORMAL, reason);
      }
      return true;
    },
    tick() {
      for (const s of [...sockets.values()]) {
        if (!s.live) continue;
        flush(s);
        if (sockets.has(s.id)) receive(s);
      }
    },
    size: () => sockets.size,
    closeAll() {
      for (const s of [...sockets.values()]) drop(s);
    },
  };
}
