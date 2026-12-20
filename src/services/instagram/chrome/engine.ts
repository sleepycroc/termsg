import { ptr, type Pointer } from "bun:ffi";
import {
  cString,
  dataCallback,
  MSG_DONE,
  MULTI_PIPELINING,
  OPT,
  PAUSE_CONT,
  PIPE_MULTIPLEX,
  pointer,
  readMessage,
  WRITEFUNC_PAUSE,
} from "./curl.ts";
import { FROM_HELPER, jsonPayload, type FrameType, type RequestHead } from "./ipc.ts";

/** What the helper's loop drives: one curl multi handle and its transfers. */
export interface Engine {
  start(id: number, head: RequestHead, body: Uint8Array): void;
  abort(id: number): void;
  credit(id: number, bytes: number): void;
  /** perform → info_read → poll (up to `pollMs` while transfers run); whether any still run. */
  step(pollMs: number): boolean;
  close(): void;
}

export type Send = (type: FrameType, id: number, payload?: Uint8Array) => void;

type Returned = Pointer | bigint | null;

/** The libcurl calls the engine makes (`Curl` has them all); tests give a fake. */
export interface EngineCurl {
  curl_multi_init(): Returned;
  curl_multi_cleanup(multi: Pointer): number;
  curl_multi_add_handle(multi: Pointer, easy: Pointer): number;
  curl_multi_remove_handle(multi: Pointer, easy: Pointer): number;
  curl_multi_perform(multi: Pointer, running: Pointer): number;
  curl_multi_poll(multi: Pointer, fds: null, count: number, timeoutMs: number, out: null): number;
  curl_multi_info_read(multi: Pointer, queued: Pointer): Returned;
  curl_easy_init(): Returned;
  curl_easy_cleanup(easy: Pointer): void;
  curl_easy_impersonate(easy: Pointer, target: string, defaultHeaders: number): number;
  curl_easy_pause(easy: Pointer, action: number): number;
  curl_easy_strerror(code: number): string | null;
  curl_slist_append(list: Pointer | null, line: Uint8Array): Returned;
  curl_slist_free_all(list: Pointer): void;
  termsg_setopt_long(easy: Pointer, option: number, value: number): number;
  termsg_setopt_ptr(easy: Pointer, option: number, value: Pointer | Uint8Array | null): number;
  termsg_setopt_off(easy: Pointer, option: number, value: number): number;
  termsg_multi_setopt_long(multi: Pointer, option: number, value: number): number;
}

/** Builds a data callback for curl (`dataCallback`); tests take the handler to call it directly. */
export type MakeCallback = (
  handle: (id: number, bytes: Uint8Array) => number,
  onError: (error: unknown) => void,
) => { readonly ptr: Pointer | null; close(): void };

/** Unread bytes a stream may have in flight before its transfer pauses. */
export const STREAM_CREDIT = 1024 * 1024;
const ERROR_BUFFER_BYTES = 256;
const TIMEOUT_MS = 120_000;

interface Transfer {
  readonly id: number;
  readonly easy: Pointer;
  readonly slist: Pointer | null;
  readonly errors: Uint8Array;
  credit: number;
  paused: boolean;
  headSent: boolean;
  status: number;
  httpVersion: string;
  lines: string[];
}

const decoder = new TextDecoder();

export function curlEngine(
  curl: EngineCurl,
  send: Send,
  options: { readonly caFile?: string },
  makeCallback: MakeCallback = dataCallback,
): Engine {
  const multi = pointer(curl.curl_multi_init());
  if (multi === null) throw new Error("curl_multi_init failed");
  curl.termsg_multi_setopt_long(multi, MULTI_PIPELINING, PIPE_MULTIPLEX);
  const transfers = new Map<number, Transfer>();
  const byEasy = new Map<number, Transfer>();
  const running = new Int32Array(1);
  const queued = new Int32Array(1);

  const sendHead = (t: Transfer) => {
    t.headSent = true;
    const head = { status: t.status, httpVersion: t.httpVersion, headers: t.lines };
    send(FROM_HELPER.resHead, t.id, jsonPayload(head));
  };
  const report = (error: unknown) =>
    process.stderr.write(`chrome helper callback: ${String(error)}\n`);
  const onWrite = makeCallback((id, bytes) => {
    const t = transfers.get(id);
    if (t === undefined) return 0;
    if (!t.headSent) sendHead(t);
    if (t.credit <= 0) {
      t.paused = true;
      return WRITEFUNC_PAUSE;
    }
    t.credit -= bytes.length;
    send(FROM_HELPER.resChunk, id, bytes);
    return bytes.length;
  }, report);
  const onHeader = makeCallback((id, bytes) => {
    const t = transfers.get(id);
    if (t === undefined) return 0;
    const line = decoder.decode(bytes).replace(/\r?\n$/, "");
    const status = /^HTTP\/(\S+) (\d{3})/.exec(line);
    if (status !== null) {
      t.httpVersion = status[1] ?? "";
      t.status = Number(status[2]);
      t.lines = [];
    } else if (line === "") {
      if (t.status >= 200 && !t.headSent) sendHead(t);
    } else {
      t.lines.push(line);
    }
    return bytes.length;
  }, report);

  const drop = (t: Transfer) => {
    curl.curl_multi_remove_handle(multi, t.easy);
    curl.curl_easy_cleanup(t.easy);
    if (t.slist !== null) curl.curl_slist_free_all(t.slist);
    transfers.delete(t.id);
    byEasy.delete(Number(t.easy));
  };
  const fail = (id: number, curlCode: number, message: string) =>
    send(FROM_HELPER.err, id, jsonPayload({ curlCode, message }));
  const errorText = (t: Transfer, code: number) => {
    const text = decoder.decode(t.errors).replace(/\0.*$/s, "");
    return text === "" ? (curl.curl_easy_strerror(code) ?? `curl error ${code}`) : text;
  };

  const configure = (t: Transfer, head: RequestHead, body: Uint8Array): number => {
    const { easy } = t;
    const accept = head.headers.find(([name]) => name === "accept-encoding")?.[1];
    const order = [...new Set(head.headers.map(([name]) => name))].join(",");
    const codes = [
      curl.curl_easy_impersonate(easy, head.target, 0),
      curl.termsg_setopt_ptr(easy, OPT.errorBuffer, ptr(t.errors)),
      curl.termsg_setopt_ptr(easy, OPT.url, cString(head.url)),
      curl.termsg_setopt_ptr(easy, OPT.writeFunction, onWrite.ptr),
      curl.termsg_setopt_long(easy, OPT.writeData, t.id),
      curl.termsg_setopt_ptr(easy, OPT.headerFunction, onHeader.ptr),
      curl.termsg_setopt_long(easy, OPT.headerData, t.id),
      curl.termsg_setopt_ptr(easy, OPT.httpHeader, t.slist),
      curl.termsg_setopt_ptr(easy, OPT.httpHeaderOrder, cString(order)),
      curl.termsg_setopt_long(easy, OPT.followLocation, 0),
      curl.termsg_setopt_long(easy, OPT.pipeWait, 1),
      // After the target, which gives every stream weight 256: Chrome weighs a `fetch` lower.
      curl.termsg_setopt_long(easy, OPT.streamWeight, head.weight),
      curl.termsg_setopt_long(easy, OPT.streamExclusive, 1),
      curl.termsg_setopt_long(easy, OPT.noSignal, 1),
      curl.termsg_setopt_long(easy, OPT.timeoutMs, TIMEOUT_MS),
      ...(accept === undefined
        ? []
        : [curl.termsg_setopt_ptr(easy, OPT.acceptEncoding, cString(accept))]),
      ...(options.caFile === undefined
        ? []
        : [curl.termsg_setopt_ptr(easy, OPT.caInfo, cString(options.caFile))]),
    ];
    if (head.method === "POST" || body.length > 0) {
      // COPYPOSTFIELDS copies POSTFIELDSIZE_LARGE bytes, so the size goes first.
      const copy = body.length === 0 ? new Uint8Array(1) : body;
      codes.push(curl.termsg_setopt_off(easy, OPT.postFieldSizeLarge, body.length));
      codes.push(curl.termsg_setopt_ptr(easy, OPT.copyPostFields, ptr(copy)));
    }
    if (head.method !== "GET" && head.method !== "POST") {
      codes.push(curl.termsg_setopt_ptr(easy, OPT.customRequest, cString(head.method)));
    }
    return codes.find((code) => code !== 0) ?? 0;
  };

  return {
    start(id, head, body) {
      const easy = pointer(curl.curl_easy_init());
      if (easy === null) return fail(id, -1, "curl_easy_init failed");
      let slist: Pointer | null = null;
      for (const [name, value] of head.headers) {
        slist = pointer(curl.curl_slist_append(slist, cString(`${name}: ${value}`)));
      }
      const t: Transfer = {
        id,
        easy,
        slist,
        errors: new Uint8Array(ERROR_BUFFER_BYTES),
        credit: STREAM_CREDIT,
        paused: false,
        headSent: false,
        status: 0,
        httpVersion: "",
        lines: [],
      };
      transfers.set(id, t);
      byEasy.set(Number(easy), t);
      const code = configure(t, head, body);
      if (code !== 0) {
        fail(id, code, errorText(t, code));
        return drop(t);
      }
      curl.curl_multi_add_handle(multi, easy);
    },
    abort(id) {
      const t = transfers.get(id);
      if (t !== undefined) drop(t);
    },
    credit(id, bytes) {
      const t = transfers.get(id);
      if (t === undefined) return;
      t.credit += bytes;
      if (t.paused && t.credit > 0) {
        t.paused = false;
        curl.curl_easy_pause(t.easy, PAUSE_CONT);
      }
    },
    step(pollMs) {
      curl.curl_multi_perform(multi, ptr(running));
      for (;;) {
        const message = pointer(curl.curl_multi_info_read(multi, ptr(queued)));
        if (message === null) break;
        const done = readMessage(message);
        const t = byEasy.get(done.easy);
        if (done.msg !== MSG_DONE || t === undefined) continue;
        if (done.result !== 0) fail(t.id, done.result, errorText(t, done.result));
        else {
          if (!t.headSent) sendHead(t);
          send(FROM_HELPER.resEnd, t.id);
        }
        drop(t);
      }
      if (transfers.size === 0) return false;
      curl.curl_multi_poll(multi, null, 0, pollMs, null);
      return true;
    },
    close() {
      for (const t of [...transfers.values()]) drop(t);
      curl.curl_multi_cleanup(multi);
      onWrite.close();
      onHeader.close();
    },
  };
}
