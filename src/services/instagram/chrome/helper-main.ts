/**
 * The Chrome network helper process: `bun helper-main.ts <library> [<ca file>]`. termsg spawns one
 * per process and talks to it in frames over stdin and stdout (`ipc.ts`); its stderr goes to
 * termsg's log file. A start failure (the library or the `cc` shim) is reported as `ERR` id 0.
 */
import { openCurl } from "./curl.ts";
import { curlEngine, type Send } from "./engine.ts";
import { encodeFrame, FROM_HELPER, jsonPayload } from "./ipc.ts";
import { serve } from "./serve.ts";

const [libraryPath = "", caFile] = process.argv.slice(2);
const out = Bun.stdout.writer();
const send: Send = (type, id, payload) => {
  void out.write(encodeFrame(type, id, payload));
  void out.flush();
};

let engine;
try {
  engine = curlEngine(openCurl(libraryPath), send, caFile === undefined ? {} : { caFile });
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`chrome helper could not start: ${message}\n`);
  send(FROM_HELPER.err, 0, jsonPayload({ curlCode: -1, message }));
  await out.flush();
  process.exit(1);
}
await serve(Bun.stdin.stream(), send, engine);
await out.flush();
process.exit(0);
