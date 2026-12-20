/**
 * The FFI checks of `curl-ffi.test.ts`, run in a process of their own as the helper runs: libcurl
 * shares no process with anything else (macOS frameworks another test loads break an in-process
 * libcurl-impersonate). `bun curl-probe.test-support.ts <library> <url> <ca file> <ok|throw>`
 * prints one JSON line.
 */
import { ptr } from "bun:ffi";
import {
  cString,
  dataCallback,
  INFO_HTTP_VERSION,
  longOut,
  MSG_DONE,
  OPT,
  openCurl,
  pointer,
  readMessage,
} from "./curl.ts";
import { sha256 } from "./install.ts";

const [library = "", url = "", caFile = "", mode = "ok"] = process.argv.slice(2);
const curl = openCurl(library);
const chunks: Uint8Array[] = [];
const ids: number[] = [];
const errors: string[] = [];
const onData = dataCallback(
  (id, bytes) => {
    if (mode === "throw") throw new Error("handler broke");
    ids.push(id);
    chunks.push(bytes);
    return bytes.length;
  },
  (error) => errors.push(String(error)),
);
const multi = pointer(curl.curl_multi_init());
const easy = pointer(curl.curl_easy_init());
if (multi === null || easy === null) throw new Error("curl init failed");
const keep = [cString(url), cString(caFile)];
curl.termsg_setopt_ptr(easy, OPT.url, ptr(keep[0] ?? new Uint8Array(1)));
curl.termsg_setopt_ptr(easy, OPT.caInfo, ptr(keep[1] ?? new Uint8Array(1)));
curl.termsg_setopt_long(easy, OPT.httpVersion, 3);
curl.termsg_setopt_ptr(easy, OPT.writeFunction, onData.ptr);
curl.termsg_setopt_long(easy, OPT.writeData, 7);
curl.curl_multi_add_handle(multi, easy);
const running = new Int32Array(1);
const queued = new Int32Array(1);
let result: number | undefined;
while (result === undefined) {
  curl.curl_multi_perform(multi, ptr(running));
  const message = pointer(curl.curl_multi_info_read(multi, ptr(queued)));
  if (message !== null && readMessage(message).msg === MSG_DONE)
    result = readMessage(message).result;
  else curl.curl_multi_poll(multi, null, 0, 50, null);
}
const version = longOut();
curl.termsg_getinfo(easy, INFO_HTTP_VERSION, version.pointer);
console.log(
  JSON.stringify({
    result,
    httpVersion: version.value(),
    chunks: chunks.length,
    sha256: sha256(Buffer.concat(chunks)),
    ids: [...new Set(ids)],
    errors,
    offsets: [0, 1, 2].map((field) => curl.termsg_msg_offset(field)),
  }),
);
