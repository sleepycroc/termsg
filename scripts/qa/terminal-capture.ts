#!/usr/bin/env bun
/**
 * Runs a command in a real PTY, types scripted lines into it, renders the captured bytes with
 * xterm.js in a headless WebView, and writes `terminal.png` and `terminal.txt` for PR evidence.
 *
 *   bun scripts/qa/terminal-capture.ts --out <dir> [--cols 100] [--rows 32] \
 *     [--line <text>]... [--quit <text>] -- <command> [args...]
 *
 * Each `--line` is typed, then Enter is pressed; the script waits for the output to go quiet
 * after every step. `--quit` is typed last (after the capture) to end the program.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const QUIET_MS = 400;
const STEP_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 5_000;
const PADDING_PX = 12;

interface Options {
  readonly out: string;
  readonly cols: number;
  readonly rows: number;
  readonly lines: readonly string[];
  readonly quit: string | undefined;
  readonly command: readonly string[];
}

function parseOptions(argv: readonly string[]): Options {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      out: { type: "string" },
      cols: { type: "string", default: "100" },
      rows: { type: "string", default: "32" },
      line: { type: "string", multiple: true, default: [] },
      quit: { type: "string" },
    },
    allowPositionals: true,
  });
  if (values.out === undefined || positionals.length === 0) {
    throw new Error("usage: terminal-capture.ts --out <dir> [--line <text>]... -- <command...>");
  }
  return {
    out: values.out,
    cols: Number(values.cols),
    rows: Number(values.rows),
    lines: values.line,
    quit: values.quit,
    command: positionals,
  };
}

/** Collects PTY output and resolves `quiet()` once no bytes arrived for `QUIET_MS`. */
function outputRecorder() {
  const chunks: Uint8Array[] = [];
  let onData = () => {};
  return {
    chunks,
    record(data: Uint8Array) {
      chunks.push(data.slice());
      onData();
    },
    quiet(): Promise<void> {
      return new Promise((resolve, reject) => {
        let timer = setTimeout(finish, QUIET_MS);
        const deadline = setTimeout(() => {
          clearTimeout(timer);
          reject(new Error(`output did not settle within ${STEP_TIMEOUT_MS} ms`));
        }, STEP_TIMEOUT_MS);
        onData = () => {
          clearTimeout(timer);
          timer = setTimeout(finish, QUIET_MS);
        };
        function finish() {
          clearTimeout(deadline);
          onData = () => {};
          resolve();
        }
      });
    },
  };
}

async function capture(options: Options): Promise<Uint8Array> {
  const recorder = outputRecorder();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "CI"));
  const proc = Bun.spawn([...options.command], {
    env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    terminal: {
      cols: options.cols,
      rows: options.rows,
      data: (_terminal, data) => recorder.record(data),
    },
  });
  const { terminal } = proc;
  if (terminal === undefined) throw new Error("the PTY was not created");
  try {
    await recorder.quiet();
    for (const line of options.lines) {
      terminal.write(line);
      await recorder.quiet();
      terminal.write("\r");
      await recorder.quiet();
    }
    return Buffer.concat(recorder.chunks);
  } finally {
    if (options.quit !== undefined) terminal.write(`${options.quit}\r`);
    const exited = await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS).then(() => null)]);
    if (exited === null) proc.kill("SIGKILL");
    terminal.close();
  }
}

function page(cols: number, rows: number): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/xterm.css"><script src="/xterm.js"></script>
<style>html,body{margin:0;background:#1e1e1e}#t{display:inline-block;padding:${PADDING_PX}px}</style>
</head><body><div id="t"></div><script>
window.term = new Terminal({ cols: ${cols}, rows: ${rows}, fontSize: 14, allowProposedApi: true,
  fontFamily: 'Menlo, "Apple SD Gothic Neo", monospace', theme: { background: "#1e1e1e" } });
term.open(document.getElementById("t"));
</script></body></html>`;
}

interface Rendered {
  readonly png: Blob;
  readonly text: string;
}

async function render(bytes: Uint8Array, cols: number, rows: number): Promise<Rendered> {
  const html = page(cols, rows);
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    routes: {
      "/": new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }),
      "/xterm.js": new Response(
        Bun.file(Bun.resolveSync("@xterm/xterm/lib/xterm.js", import.meta.dir)),
      ),
      "/xterm.css": new Response(
        Bun.file(Bun.resolveSync("@xterm/xterm/css/xterm.css", import.meta.dir)),
      ),
    },
  });
  const load = async (view: Bun.WebView) => {
    await view.navigate(server.url.href);
    await view.evaluate(
      `document.fonts.ready.then(() => new Promise((done) => term.write(Uint8Array.fromBase64(${JSON.stringify(
        Buffer.from(bytes).toString("base64"),
      )}), done)))
        .then(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))))`,
    );
  };
  try {
    const size = await (async () => {
      await using probe = new Bun.WebView({ width: 2000, height: 1400 });
      await load(probe);
      return await probe.evaluate<{ width: number; height: number }>(
        `(() => { const r = document.getElementById("t").getBoundingClientRect();
          return { width: Math.ceil(r.width), height: Math.ceil(r.height) }; })()`,
      );
    })();
    await using view = new Bun.WebView(size);
    await load(view);
    const text = await view.evaluate<string>(
      `(() => { const b = term.buffer.active; const out = [];
        for (let i = 0; i < b.length; i++) out.push(b.getLine(i)?.translateToString(true) ?? "");
        return out.join("\\n").trimEnd(); })()`,
    );
    return { png: await view.screenshot(), text };
  } finally {
    await server.stop(true);
  }
}

const options = parseOptions(Bun.argv.slice(2));
const bytes = await capture(options);
const { png, text } = await render(bytes, options.cols, options.rows);
await mkdir(options.out, { recursive: true });
await Bun.write(join(options.out, "terminal.png"), png);
await Bun.write(join(options.out, "terminal.txt"), `${text}\n`);
console.log(`wrote ${join(options.out, "terminal.png")} and terminal.txt`);
