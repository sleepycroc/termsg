/**
 * Why the helper keeps a WebSocket's easy handle in the multi (#88 D8 amendment), checked in a
 * process of its own as `curl-probe.test-support.ts` is: `bun ws-probe.test-support.ts <library>
 * <url> <ca file> <remove|keep>` upgrades with `CONNECT_ONLY=2`, then either removes the handle
 * from the multi or keeps it, and prints the first `curl_ws_recv` result that is not `CURLE_AGAIN`,
 * the frame it read, and one `curl_ws_send` result, as one JSON line.
 */
import { ptr } from "bun:ffi";
import {
  CONNECT_ONLY_WS,
  CURLE_AGAIN,
  cString,
  HTTP_VERSION_1_1,
  MSG_DONE,
  OPT,
  openCurl,
  pointer,
  readMessage,
  readWsFrame,
  WS,
} from "./curl.ts";

const [library = "", url = "", caFile = "", mode = "keep"] = process.argv.slice(2);
const curl = openCurl(library);
const multi = pointer(curl.curl_multi_init());
const easy = pointer(curl.curl_easy_init());
if (multi === null || easy === null) throw new Error("curl init failed");
const keep = [cString(url), cString(caFile)];
curl.curl_easy_impersonate(easy, "chrome154", 0);
curl.termsg_setopt_ptr(easy, OPT.url, keep[0] ?? null);
curl.termsg_setopt_ptr(easy, OPT.caInfo, keep[1] ?? null);
curl.termsg_setopt_long(easy, OPT.connectOnly, CONNECT_ONLY_WS);
curl.termsg_setopt_long(easy, OPT.httpVersion, HTTP_VERSION_1_1);
curl.termsg_setopt_long(easy, OPT.sslEnableAlps, 0);
curl.curl_multi_add_handle(multi, easy);
const running = new Int32Array(1);
const queued = new Int32Array(1);
let upgrade: number | undefined;
while (upgrade === undefined) {
  curl.curl_multi_perform(multi, ptr(running));
  const message = pointer(curl.curl_multi_info_read(multi, ptr(queued)));
  if (message !== null && readMessage(message).msg === MSG_DONE)
    upgrade = readMessage(message).result;
  else curl.curl_multi_poll(multi, null, 0, 50, null);
}
if (mode === "remove") curl.curl_multi_remove_handle(multi, easy);

const buffer = new Uint8Array(1024);
const got = new BigUint64Array(1);
const meta = new BigUint64Array(1);
let recv = CURLE_AGAIN;
while (recv === CURLE_AGAIN) {
  recv = curl.curl_ws_recv(easy, ptr(buffer), buffer.length, ptr(got), ptr(meta));
  if (recv === CURLE_AGAIN) {
    curl.curl_multi_perform(multi, ptr(running));
    curl.curl_multi_poll(multi, null, 0, 50, null);
  }
}
const frame = recv === 0 ? readWsFrame(meta) : undefined;
const data = new TextDecoder().decode(buffer.slice(0, Number(got[0])));
const payload = new Uint8Array([1, 2, 3]);
const sent = new BigUint64Array(1);
const send = curl.curl_ws_send(easy, ptr(payload), payload.length, ptr(sent), 0, WS.binary);
console.log(
  JSON.stringify({
    upgrade,
    recv,
    binary: frame === undefined ? null : (frame.flags & WS.binary) !== 0,
    data,
    send,
  }),
);
