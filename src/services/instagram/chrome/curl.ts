import { cc, dlopen, FFIType, JSCallback, ptr, read, toArrayBuffer, type Pointer } from "bun:ffi";
import { join } from "node:path";

/** The libcurl option, info and flag numbers termsg uses (`curl/curl.h`, `curl/multi.h` of 8.x). */
export const OPT = {
  writeData: 10001,
  url: 10002,
  errorBuffer: 10010,
  writeFunction: 20011,
  httpHeader: 10023,
  headerData: 10029,
  customRequest: 10036,
  post: 47,
  followLocation: 52,
  caInfo: 10065,
  headerFunction: 20079,
  httpVersion: 84,
  noSignal: 99,
  acceptEncoding: 10102,
  postFieldSizeLarge: 30120,
  timeoutMs: 155,
  copyPostFields: 10165,
  pipeWait: 237,
  /** curl-impersonate's comma-separated header order; the target's own order otherwise wins. */
  httpHeaderOrder: 11030,
} as const;
export const INFO_HTTP_VERSION = 0x200000 + 46;
export const MULTI_PIPELINING = 3;
export const PIPE_MULTIPLEX = 2;
export const WRITEFUNC_PAUSE = 0x10000001;
export const PAUSE_CONT = 0;
export const MSG_DONE = 1;
/** `struct CURLMsg` on LP64: `msg` at 0, `easy_handle` at 8, `data.result` at 16. */
export const MSG_OFFSETS = { msg: 0, easy: 8, result: 16 } as const;

const { ptr: P, i32, i64, u64, cstring, void: none } = FFIType;

const SYMBOLS = {
  curl_global_init: { args: [i64], returns: i32 },
  curl_version: { args: [], returns: cstring },
  curl_easy_init: { args: [], returns: P },
  curl_easy_cleanup: { args: [P], returns: none },
  curl_easy_impersonate: { args: [P, cstring, i32], returns: i32 },
  curl_easy_pause: { args: [P, i32], returns: i32 },
  curl_easy_strerror: { args: [i32], returns: cstring },
  curl_slist_append: { args: [P, cstring], returns: P },
  curl_slist_free_all: { args: [P], returns: none },
  curl_multi_init: { args: [], returns: P },
  curl_multi_cleanup: { args: [P], returns: i32 },
  curl_multi_add_handle: { args: [P, P], returns: i32 },
  curl_multi_remove_handle: { args: [P, P], returns: i32 },
  curl_multi_perform: { args: [P, P], returns: i32 },
  curl_multi_poll: { args: [P, P, u64, i32, P], returns: i32 },
  curl_multi_info_read: { args: [P, P], returns: P },
} as const;

const SHIM = {
  termsg_bind: { args: [cstring], returns: i32 },
  termsg_setopt_long: { args: [P, i32, i64], returns: i32 },
  termsg_setopt_ptr: { args: [P, i32, P], returns: i32 },
  termsg_setopt_off: { args: [P, i32, i64], returns: i32 },
  termsg_getinfo: { args: [P, i32, P], returns: i32 },
  termsg_multi_setopt_long: { args: [P, i32, i64], returns: i32 },
  termsg_msg_offset: { args: [i32], returns: i32 },
} as const;

/** The loaded library: its own fixed-arity symbols and the `cc` shim's wrappers of the variadic ones. */
export function openCurl(libraryPath: string) {
  const lib = dlopen(libraryPath, SYMBOLS);
  const shim = cc({ source: join(import.meta.dir, "shim.c"), symbols: SHIM });
  const bound = shim.symbols.termsg_bind(libraryPath);
  if (bound !== 0) throw new Error(`the cc shim could not bind ${libraryPath} (${bound})`);
  lib.symbols.curl_global_init(3);
  return { ...lib.symbols, ...shim.symbols };
}

export type Curl = ReturnType<typeof openCurl>;

/** A NUL-terminated copy of `text` that lives as long as the returned buffer is referenced. */
export const cString = (text: string): Buffer => Buffer.from(`${text}\0`);

/** A returned pointer; a 64-bit value beyond a double's integers never names memory termsg uses. */
export function pointer(value: Pointer | bigint | null): Pointer | null {
  if (typeof value === "bigint") throw new Error("libcurl returned a pointer beyond 2^53");
  return value;
}

/**
 * One libcurl data callback (`size_t (char *, size_t, size_t, void *)`) for the whole process,
 * routed by the userdata id (set as a `long` through the shim, read back as the pointer's value). It copies the bytes, because curl reuses its buffer, and turns any
 * exception into 0, which curl answers with `CURLE_WRITE_ERROR`: nothing throws across the FFI
 * boundary. It runs synchronously inside `curl_multi_perform` on the calling thread.
 */
export function dataCallback(
  handle: (id: number, bytes: Uint8Array) => number,
  onError: (error: unknown) => void,
): JSCallback {
  return new JSCallback(
    (data: Pointer | null, size: number | bigint, count: number | bigint, user: Pointer | null) => {
      try {
        const length = Number(size) * Number(count);
        const bytes =
          data === null || length === 0
            ? new Uint8Array(0)
            : new Uint8Array(toArrayBuffer(data, 0, length).slice(0));
        return handle(Number(user ?? 0), bytes);
      } catch (error) {
        onError(error);
        return 0;
      }
    },
    { args: [P, u64, u64, P], returns: u64 },
  );
}

/** A finished transfer read from `curl_multi_info_read`'s `CURLMsg *`. */
export function readMessage(message: Pointer): {
  readonly msg: number;
  readonly easy: number;
  readonly result: number;
} {
  return {
    msg: read.i32(message, MSG_OFFSETS.msg),
    easy: read.ptr(message, MSG_OFFSETS.easy),
    result: read.i32(message, MSG_OFFSETS.result),
  };
}

/** A `long` out-parameter for `getinfo` and its value after the call. */
export function longOut(): { readonly pointer: Pointer; value(): number } {
  const cell = new BigInt64Array(1);
  return { pointer: ptr(cell), value: () => Number(cell[0]) };
}
