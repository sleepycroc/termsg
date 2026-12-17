import { parseArgs } from "node:util";

export interface Size {
  readonly cols: number;
  readonly rows: number;
}

/** One scripted step, run and captured in the order given on the command line. */
export type Step =
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "type"; readonly text: string }
  | { readonly kind: "key"; readonly name: string }
  | { readonly kind: "paste"; readonly text: string }
  | { readonly kind: "resize"; readonly size: Size }
  | { readonly kind: "until"; readonly text: string };

export interface Options {
  readonly out: string;
  readonly size: Size;
  readonly steps: readonly Step[];
  readonly quit: string | undefined;
  readonly afterQuit: readonly string[];
  readonly kitty: boolean;
  readonly command: readonly string[];
}

export type Parsed =
  | { readonly kind: "run"; readonly options: Options }
  | { readonly kind: "help" }
  | { readonly kind: "invalid"; readonly problem: string };

export const USAGE = `usage: bun scripts/qa/terminal-capture.ts --out <dir> [--cols 100] [--rows 32] [--kitty]
  [--line <text> | --type <text> | --key <name> | --paste <text> | --resize <cols>x<rows> | --until <text>]...
  [--quit <text>] [--after-quit <text>]... -- <command> [args...]
  keys: pageup, pagedown, enter, shift-enter, up, down, tab, esc`;

export const KEYS: Readonly<Record<string, string>> = {
  pageup: "\u001b[5~",
  pagedown: "\u001b[6~",
  enter: "\r",
  "shift-enter": "\u001b[13;2u",
  up: "\u001b[A",
  down: "\u001b[B",
  tab: "\t",
  esc: "\u001b",
};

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
      kitty: { type: "boolean", default: false },
      line: { type: "string", multiple: true, default: [] },
      type: { type: "string", multiple: true, default: [] },
      key: { type: "string", multiple: true, default: [] },
      paste: { type: "string", multiple: true, default: [] },
      resize: { type: "string", multiple: true, default: [] },
      until: { type: "string", multiple: true, default: [] },
      quit: { type: "string" },
      "after-quit": { type: "string", multiple: true, default: [] },
    },
    allowPositionals: true,
    tokens: true,
  });
}

type Token = ReturnType<typeof readArgs>["tokens"][number];

function toStep(token: Token): Step | string | undefined {
  if (token.kind !== "option" || token.value === undefined) return undefined;
  const text = token.value;
  switch (token.name) {
    case "line":
    case "type":
    case "paste":
    case "until":
      return { kind: token.name, text };
    case "key":
      return KEYS[text] === undefined
        ? `--key takes ${Object.keys(KEYS).join(", ")}, got ${text}`
        : { kind: "key", name: text };
    case "resize": {
      const size = parseSize(text);
      return size === undefined
        ? `--resize takes <cols>x<rows>, got ${text}`
        : { kind: "resize", size };
    }
    case "out":
    case "cols":
    case "rows":
    case "quit":
    case "after-quit":
      return undefined;
    default:
      return token satisfies never;
  }
}

export function parseOptions(argv: readonly string[]): Parsed {
  let args: ReturnType<typeof readArgs>;
  try {
    args = readArgs(argv);
  } catch (error) {
    if (isArgsError(error)) return { kind: "invalid", problem: error.message };
    throw error;
  }
  const { values, positionals, tokens } = args;
  if (values.help) return { kind: "help" };
  if (values.out === undefined || positionals.length === 0) {
    return { kind: "invalid", problem: "--out and a command after -- are required" };
  }
  const steps: Step[] = [];
  for (const token of tokens) {
    const step = toStep(token);
    if (typeof step === "string") return { kind: "invalid", problem: step };
    if (step !== undefined) steps.push(step);
  }
  return {
    kind: "run",
    options: {
      out: values.out,
      size: { cols: Number(values.cols), rows: Number(values.rows) },
      steps,
      quit: values.quit,
      afterQuit: values["after-quit"],
      kitty: values.kitty,
      command: positionals,
    },
  };
}
