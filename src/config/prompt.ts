export interface AskOptions {
  readonly secret: boolean;
  /** The only valid answers, for a prompter that can offer them; a terminal prompter ignores them. */
  readonly choices?: readonly string[];
}

export interface Prompter {
  /** Resolves with the typed line; rejects with `InputClosedError` on end of input or Ctrl+C. */
  ask(question: string, options: AskOptions): Promise<string>;
}

export class InputClosedError extends Error {
  override readonly name = "InputClosedError";
}

export interface PromptInput extends NodeJS.ReadableStream {
  readonly isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
}

export interface PromptOutput {
  write(text: string): unknown;
}

const CTRL_C = "\u0003";
const CTRL_D = "\u0004";
const BACKSPACES = new Set(["\u007f", "\b"]);
const ERASE_ONE = "\b \b";
const graphemes = new Intl.Segmenter();

function dropLastGrapheme(text: string): string {
  const last = [...graphemes.segment(text)].at(-1);
  return last === undefined ? text : text.slice(0, last.index);
}

/**
 * Reads lines from `input`. On a TTY it switches to raw mode and echoes typed characters itself,
 * so secret answers are never echoed; otherwise it reads plain lines (tests, pipes).
 */
export function terminalPrompter(input: PromptInput, output: PromptOutput): Prompter {
  let buffered = "";
  let ended = false;
  let wake = () => {};
  const onData = (chunk: Buffer | string) => {
    buffered += String(chunk);
    wake();
  };
  const onEnd = () => {
    ended = true;
    wake();
  };
  const nextChar = async (): Promise<string> => {
    for (;;) {
      const code = buffered.codePointAt(0);
      if (code !== undefined) {
        const char = String.fromCodePoint(code);
        buffered = buffered.slice(char.length);
        return char;
      }
      if (ended) throw new InputClosedError("input ended before an answer was given");
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };

  const readLine = async (raw: boolean, secret: boolean): Promise<string> => {
    let line = "";
    for (;;) {
      const char = await nextChar();
      if (char === "\r" || char === "\n") {
        if (char === "\r" && buffered.startsWith("\n")) buffered = buffered.slice(1);
        if (raw) output.write("\n");
        return line;
      }
      if (raw && (char === CTRL_C || (char === CTRL_D && line === ""))) {
        output.write("\n");
        throw new InputClosedError("cancelled");
      }
      if (raw && BACKSPACES.has(char)) {
        if (line !== "") {
          line = dropLastGrapheme(line);
          if (!secret) output.write(ERASE_ONE);
        }
        continue;
      }
      if (char < " ") continue;
      line += char;
      if (raw && !secret) output.write(char);
    }
  };

  return {
    async ask(question, { secret }) {
      const raw = input.isTTY === true && input.setRawMode !== undefined;
      output.write(question);
      input.setEncoding("utf8");
      if (raw) input.setRawMode?.(true);
      input.on("data", onData);
      input.on("end", onEnd);
      input.resume();
      try {
        return await readLine(raw, secret);
      } finally {
        input.off("data", onData);
        input.off("end", onEnd);
        input.pause();
        if (raw) input.setRawMode?.(false);
      }
    },
  };
}
