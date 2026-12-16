#!/usr/bin/env bun
/**
 * Runs a command in a real PTY of a set size, types scripted lines into it and captures the
 * screen after every step as `NN-<step>.png` and `.txt` (rendered with xterm.js) for PR evidence.
 *
 *   bun scripts/qa/terminal-capture.ts --out <dir> [--cols 100] [--rows 32] \
 *     [--line <text>]... [--resize <cols>x<rows>] [--quit <text>] -- <command> [args...]
 *
 * Steps: `start`, then each `--line` (typed, then Enter), then `--resize` if given, then
 * `--quit` (typed, then Enter) with a last capture once the command has exited. The script
 * waits for the output to go quiet after every step.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { render, type Segment } from "./xterm-render.ts";

const QUIET_MS = 400;
/** Startup prints a shell line well before the program's first frame. */
const STARTUP_QUIET_MS = 2_000;
const STEP_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 5_000;

interface Size {
  readonly cols: number;
  readonly rows: number;
}

interface Options {
  readonly out: string;
  readonly size: Size;
  readonly lines: readonly string[];
  readonly resize: Size | undefined;
  readonly quit: string | undefined;
  readonly command: readonly string[];
}

function parseSize(text: string): Size {
  const match = /^(\d+)x(\d+)$/.exec(text);
  if (match === null) throw new Error(`--resize takes <cols>x<rows>, got ${text}`);
  return { cols: Number(match[1]), rows: Number(match[2]) };
}

function parseOptions(argv: readonly string[]): Options {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      out: { type: "string" },
      cols: { type: "string", default: "100" },
      rows: { type: "string", default: "32" },
      line: { type: "string", multiple: true, default: [] },
      resize: { type: "string" },
      quit: { type: "string" },
    },
    allowPositionals: true,
  });
  if (values.out === undefined || positionals.length === 0) {
    throw new Error("usage: terminal-capture.ts --out <dir> [--line <text>]... -- <command...>");
  }
  return {
    out: values.out,
    size: { cols: Number(values.cols), rows: Number(values.rows) },
    lines: values.line,
    resize: values.resize === undefined ? undefined : parseSize(values.resize),
    quit: values.quit,
    command: positionals,
  };
}

/** Collects PTY output per terminal size and resolves `quiet()` once no bytes arrived for `QUIET_MS`. */
function outputRecorder(initial: Size) {
  const segments: { size: Size; chunks: Uint8Array[] }[] = [{ size: initial, chunks: [] }];
  let onData = () => {};
  return {
    record(data: Uint8Array) {
      segments.at(-1)?.chunks.push(data.slice());
      onData();
    },
    resized(size: Size) {
      segments.push({ size, chunks: [] });
    },
    snapshot: (): readonly Segment[] =>
      segments.map(({ size, chunks }) => ({ ...size, bytes: Buffer.concat(chunks) })),
    quiet(quietMs = QUIET_MS): Promise<void> {
      return new Promise((resolve, reject) => {
        let timer = setTimeout(finish, quietMs);
        const deadline = setTimeout(() => {
          clearTimeout(timer);
          reject(new Error(`output did not settle within ${STEP_TIMEOUT_MS} ms`));
        }, STEP_TIMEOUT_MS);
        onData = () => {
          clearTimeout(timer);
          timer = setTimeout(finish, quietMs);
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

const stepName = (index: number, label: string) =>
  `${String(index).padStart(2, "0")}-${label.replace(/[/\s]+/g, "_").replace(/^_/, "")}`;

async function save(out: string, name: string, segments: readonly Segment[]) {
  const { png, text } = await render(segments);
  await Bun.write(join(out, `${name}.png`), png);
  await Bun.write(join(out, `${name}.txt`), `${text}\n`);
  console.log(`wrote ${join(out, `${name}.png`)}`);
}

async function run(options: Options): Promise<void> {
  const recorder = outputRecorder(options.size);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "CI"));
  const proc = Bun.spawn([...options.command], {
    env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    terminal: {
      cols: options.size.cols,
      rows: options.size.rows,
      data: (_terminal, data) => recorder.record(data),
    },
  });
  const { terminal } = proc;
  if (terminal === undefined) throw new Error("the PTY was not created");
  let step = 0;
  const capture = async (label: string) =>
    save(options.out, stepName(step++, label), recorder.snapshot());
  try {
    await recorder.quiet(STARTUP_QUIET_MS);
    await capture("start");
    for (const line of options.lines) {
      terminal.write(line);
      await recorder.quiet();
      terminal.write("\r");
      await recorder.quiet();
      await capture(line);
    }
    if (options.resize !== undefined) {
      recorder.resized(options.resize);
      terminal.resize(options.resize.cols, options.resize.rows);
      await recorder.quiet();
      await capture(`resize-${options.resize.cols}x${options.resize.rows}`);
    }
    if (options.quit !== undefined) {
      terminal.write(`${options.quit}\r`);
      await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS)]);
      await recorder.quiet();
      await capture(`exit`);
    }
  } finally {
    const exited = await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS).then(() => null)]);
    if (exited === null) proc.kill("SIGKILL");
    terminal.close();
  }
}

const options = parseOptions(Bun.argv.slice(2));
await mkdir(options.out, { recursive: true });
await run(options);
