import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { rejectionOf } from "./fixtures.test-support.ts";
import { InputClosedError, terminalPrompter } from "./prompt.ts";

function terminal(isTTY: boolean) {
  const written: string[] = [];
  const rawModes: boolean[] = [];
  const input = Object.assign(new PassThrough(), {
    isTTY,
    setRawMode: (mode: boolean) => {
      rawModes.push(mode);
      return input;
    },
  });
  const prompter = terminalPrompter(input, { write: (text: string) => written.push(text) });
  return { input, prompter, rawModes, output: () => written.join("") };
}

describe("terminalPrompter", () => {
  test("on a TTY a secret answer is read in raw mode and never echoed", async () => {
    const t = terminal(true);
    const answer = t.prompter.ask("Token: ", { secret: true });
    t.input.write("s3cr\u007fet\r");
    expect(await answer).toBe("s3cet");
    expect(t.output()).toBe("Token: \n");
    expect(t.rawModes).toEqual([true, false]);
  });

  test("on a TTY a visible answer is echoed and backspace erases a whole Korean syllable", async () => {
    const t = terminal(true);
    const answer = t.prompter.ask("Name: ", { secret: false });
    t.input.write("팀가\u007f나\r");
    expect(await answer).toBe("팀나");
    expect(t.output()).toBe("Name: 팀가\b \b나\n");
  });

  test("Ctrl+C cancels the prompt", async () => {
    const t = terminal(true);
    const answer = t.prompter.ask("Token: ", { secret: true });
    t.input.write("abc\u0003");
    expect(await rejectionOf(answer)).toBeInstanceOf(InputClosedError);
    expect(t.rawModes).toEqual([true, false]);
  });

  test("piped input answers several prompts in order and fails once it ends", async () => {
    const t = terminal(false);
    t.input.write("team-a\r\nsecret\n");
    t.input.end();
    expect(await t.prompter.ask("Workspace: ", { secret: false })).toBe("team-a");
    expect(await t.prompter.ask("Token: ", { secret: true })).toBe("secret");
    expect(await rejectionOf(t.prompter.ask("Mode: ", { secret: false }))).toBeInstanceOf(
      InputClosedError,
    );
    expect(t.output()).toBe("Workspace: Token: Mode: ");
    expect(t.rawModes).toEqual([]);
  });
});
