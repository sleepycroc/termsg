#!/usr/bin/env bun
/**
 * Runs a command in a real PTY of a set size, plays scripted steps into it and captures the
 * screen after every step as `NN-<step>.png` and `.txt` (rendered with xterm.js) for PR evidence.
 * See `USAGE` in `terminal-capture-args.ts` for the flags.
 *
 * Steps run in the order given: `--line` (typed, then Enter), `--type` (typed only), `--key`,
 * `--paste` (bracketed, as a terminal pastes), `--resize` and `--until <text>`, which waits until
 * the output contains `text` and captures without waiting for quiet, for a screen that keeps
 * redrawing (a spinner); the step before an `--until` is neither settled nor captured. Then `--quit` is typed with Enter,
 * each `--after-quit` is typed with Enter (input for whatever runs after the program, such as a
 * shell's `read`), and two last captures follow once the command has exited: `exit`, the screen,
 * and `exit-scrollback`, the whole buffer including the scrollback. The script waits for the
 * output to go quiet after every step.
 *
 * With `--kitty` the PTY answers the kitty keyboard protocol query like a terminal that supports
 * it, and `kitty.txt` records how often the program pushed and popped the protocol.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  KEYS,
  parseOptions,
  USAGE,
  type Options,
  type Size,
  type Step,
} from "./terminal-capture-args.ts";
import { render, type RenderOptions, type Segment } from "./xterm-render.ts";

const QUIET_MS = 400;
/** Startup prints a shell line well before the program's first frame. */
const STARTUP_QUIET_MS = 2_000;
const STEP_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 5_000;

const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";
const KITTY_QUERY = "\u001b[?u";
const KITTY_REPLY = "\u001b[?0u";
const KITTY_PUSH = "\u001b[>";
const KITTY_POP = "\u001b[<u";

/** Collects PTY output per terminal size and resolves `quiet()` once no bytes arrived for `QUIET_MS`. */
function outputRecorder(initial: Size) {
  const segments: { size: Size; chunks: Uint8Array[] }[] = [{ size: initial, chunks: [] }];
  const decoder = new TextDecoder();
  let text = "";
  let onData = () => {};
  let onText = () => {};
  return {
    record(data: Uint8Array) {
      segments.at(-1)?.chunks.push(data.slice());
      text += decoder.decode(data, { stream: true });
      onData();
      onText();
    },
    /** Resolves once the output written from now on contains `wanted`. */
    until(wanted: string): Promise<void> {
      const from = text.length;
      return new Promise((resolve, reject) => {
        const deadline = setTimeout(() => {
          onText = () => {};
          reject(
            new Error(
              `the output did not show ${JSON.stringify(wanted)} within ${STEP_TIMEOUT_MS} ms`,
            ),
          );
        }, STEP_TIMEOUT_MS);
        onText = () => {
          if (!text.slice(from).includes(wanted)) return;
          clearTimeout(deadline);
          onText = () => {};
          resolve();
        };
      });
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

function kittyProtocolWatch() {
  const decoder = new TextDecoder();
  let text = "";
  let answered = 0;
  const count = (part: string) => text.split(part).length - 1;
  return {
    newQueries(data: Uint8Array): number {
      text += decoder.decode(data, { stream: true });
      const fresh = count(KITTY_QUERY) - answered;
      answered += fresh;
      return fresh;
    },
    summary: () => `queries ${answered}, pushed ${count(KITTY_PUSH)}, popped ${count(KITTY_POP)}\n`,
  };
}

const stepName = (index: number, label: string) =>
  `${String(index).padStart(2, "0")}-${label.replace(/[/\s\\]+/g, "_").replace(/^_/, "")}`;

function stepLabel(step: Step): string {
  switch (step.kind) {
    case "line":
      return step.text;
    case "type":
      return `type-${step.text}`;
    case "key":
      return `key-${step.name}`;
    case "paste":
      return "paste";
    case "resize":
      return `resize-${step.size.cols}x${step.size.rows}`;
    case "until":
      return `until-${step.text}`;
    default:
      return step satisfies never;
  }
}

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
  const protocol = kittyProtocolWatch();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "CI"));
  const proc = Bun.spawn([...options.command], {
    env: { ...env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    terminal: {
      cols: options.size.cols,
      rows: options.size.rows,
      data: (pty, data) => {
        recorder.record(data);
        const queries = protocol.newQueries(data);
        if (options.kitty && queries > 0) pty.write(KITTY_REPLY.repeat(queries));
      },
    },
  });
  const { terminal } = proc;
  if (terminal === undefined) throw new Error("the PTY was not created");
  let index = 0;
  const capture = async (label: string) =>
    save(options.out, stepName(index++, label), recorder.snapshot());
  const play = async (step: Step, settle: boolean) => {
    switch (step.kind) {
      case "line":
        terminal.write(step.text);
        if (settle) await recorder.quiet();
        terminal.write("\r");
        return;
      case "type":
        terminal.write(step.text);
        return;
      case "key":
        terminal.write(KEYS[step.name] ?? "");
        return;
      case "paste":
        terminal.write(`${PASTE_START}${step.text}${PASTE_END}`);
        return;
      case "resize":
        recorder.resized(step.size);
        terminal.resize(step.size.cols, step.size.rows);
        return;
      case "until":
        return;
      default:
        step satisfies never;
    }
  };
  try {
    await recorder.quiet(STARTUP_QUIET_MS);
    await capture("start");
    const { steps } = options;
    for (let at = 0; at < steps.length; at++) {
      const step = steps[at];
      if (step === undefined) break;
      const next = steps[at + 1];
      const until = step.kind === "until" ? step : next?.kind === "until" ? next : undefined;
      if (until === undefined) {
        await play(step, true);
        await recorder.quiet();
        await capture(stepLabel(step));
        continue;
      }
      // The wait starts before the step that makes the text appear.
      const appears = recorder.until(until.text);
      await play(step, false);
      await appears;
      // Let the frame that carried the text finish drawing.
      await Bun.sleep(QUIET_MS);
      await capture(stepLabel(until));
      if (until === next) at++;
    }
    if (options.quit !== undefined) {
      terminal.write(`${options.quit}\r`);
      for (const text of options.afterQuit) {
        await recorder.quiet();
        terminal.write(`${text}\r`);
      }
      await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS)]);
      await recorder.quiet();
      await capture("exit");
      await save(options.out, stepName(index++, "exit-scrollback"), recorder.snapshot(), {
        fullHeight: true,
      });
    }
  } finally {
    const exited = await Promise.race([proc.exited, Bun.sleep(EXIT_TIMEOUT_MS).then(() => null)]);
    if (exited === null) proc.kill("SIGKILL");
    terminal.close();
    if (options.kitty) await Bun.write(join(options.out, "kitty.txt"), protocol.summary());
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
