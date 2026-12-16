#!/usr/bin/env bun
/**
 * Runs a command in a real PTY of a set size, types scripted lines into it and captures the
 * screen after every step as `NN-<step>.png` and `.txt` (rendered with xterm.js) for PR evidence.
 *
 *   bun scripts/qa/terminal-capture.ts --out <dir> [--cols 100] [--rows 32] \
 *     [--line <text>]... [--key pageup|pagedown]... [--resize <cols>x<rows>]... [--quit <text>] \
 *     -- <command> [args...]
 *
 * Steps: `start`, then each `--line` (typed, then Enter), then each `--key`, then each `--resize`, then `--quit`
 * (typed, then Enter) with two last captures once the command has exited: `exit`, the screen,
 * and `exit-scrollback`, the whole buffer including the scrollback. The script waits for the
 * output to go quiet after every step.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { render, type RenderOptions, type Segment } from "./xterm-render.ts";

const QUIET_MS = 400;
/** Startup prints a shell line well before the program's first frame. */
const STARTUP_QUIET_MS = 2_000;
const STEP_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 5_000;

interface Size {
  readonly cols: number;
  readonly rows: number;
}

const USAGE = `usage: bun scripts/qa/terminal-capture.ts --out <dir> [--cols 100] [--rows 32]
  [--line <text>]... [--key pageup|pagedown]... [--resize <cols>x<rows>]... [--quit <text>]
  -- <command> [args...]`;

const KEYS: Readonly<Record<string, string>> = { pageup: "\u001b[5~", pagedown: "\u001b[6~" };

interface Options {
  readonly out: string;
  readonly size: Size;
  readonly lines: readonly string[];
  readonly keys: readonly string[];
  readonly resizes: readonly Size[];
  readonly quit: string | undefined;
  readonly command: readonly string[];
}

type Parsed =
  | { readonly kind: "run"; readonly options: Options }
  | { readonly kind: "help" }
  | { readonly kind: "invalid"; readonly problem: string };

function parseSize(text: string): Size | undefined {
  const match = /^(\d+)x(\d+)$/.exec(text);
  return match === null ? undefined : { cols: Number(match[1]), rows: Number(match[2]) };
}

/** `parseArgs` reports an unknown or malformed flag as a `TypeError` with an `ERR_PARSE_ARGS_*` code. */
function isArgsError(error: unknown): error is TypeError {
  return (
    error instanceof TypeError &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith("ERR_PARSE_ARGS_")
  );
}

function readArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      help: { type: "boolean", short: "h", default: false },
      out: { type: "string" },
      cols: { type: "string", default: "100" },
      rows: { type: "string", default: "32" },
      line: { type: "string", multiple: true, default: [] },
      key: { type: "string", multiple: true, default: [] },
      resize: { type: "string", multiple: true, default: [] },
      quit: { type: "string" },
    },
    allowPositionals: true,
  });
}

function parseOptions(argv: readonly string[]): Parsed {
  let args: ReturnType<typeof readArgs>;
  try {
    args = readArgs(argv);
  } catch (error) {
    if (isArgsError(error)) return { kind: "invalid", problem: error.message };
    throw error;
  }
  const { values, positionals } = args;
  if (values.help) return { kind: "help" };
  if (values.out === undefined || positionals.length === 0) {
    return { kind: "invalid", problem: "--out and a command after -- are required" };
  }
  const resizes = values.resize.map(parseSize);
  const bad = values.resize.find((_, index) => resizes[index] === undefined);
  if (bad !== undefined) {
    return { kind: "invalid", problem: `--resize takes <cols>x<rows>, got ${bad}` };
  }
  const unknownKey = values.key.find((key) => KEYS[key] === undefined);
  if (unknownKey !== undefined) {
    return { kind: "invalid", problem: `--key takes pageup or pagedown, got ${unknownKey}` };
  }
  return {
    kind: "run",
    options: {
      out: values.out,
      size: { cols: Number(values.cols), rows: Number(values.rows) },
      lines: values.line,
      keys: values.key,
      resizes: resizes.filter((size) => size !== undefined),
      quit: values.quit,
      command: positionals,
    },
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

async function save(
  out: string,
  name: string,
  segments: readonly Segment[],
  options: RenderOptions = {},
) {
  const { png, text } = await render(segments, options);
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
    for (const key of options.keys) {
      terminal.write(KEYS[key] ?? "");
      await recorder.quiet();
      await capture(`key-${key}`);
    }
    for (const size of options.resizes) {
      recorder.resized(size);
      terminal.resize(size.cols, size.rows);
      await recorder.quiet();
      await capture(`resize-${size.cols}x${size.rows}`);
    }
    if (options.quit !== undefined) {
      terminal.write(`${options.quit}\r`);
      await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS)]);
      await recorder.quiet();
      await capture("exit");
      await save(options.out, stepName(step++, "exit-scrollback"), recorder.snapshot(), {
        fullHeight: true,
      });
    }
  } finally {
    const exited = await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS).then(() => null)]);
    if (exited === null) proc.kill("SIGKILL");
    terminal.close();
  }
}

const parsed = parseOptions(Bun.argv.slice(2));
switch (parsed.kind) {
  case "help":
    console.log(USAGE);
    break;
  case "invalid":
    console.error(`terminal-capture: ${parsed.problem}\n${USAGE}`);
    process.exitCode = 2;
    break;
  case "run":
    await mkdir(parsed.options.out, { recursive: true });
    await run(parsed.options);
    break;
  default:
    parsed satisfies never;
}
