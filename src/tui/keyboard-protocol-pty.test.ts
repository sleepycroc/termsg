import { describe, expect, test } from "bun:test";
import type { TuiMode } from "../config/tui-mode.ts";
import { ptyChild, PTY_TEST_TIMEOUT_MS } from "./pty.test-support.ts";
import { KEYS } from "./terminal.test-support.ts";

const PUSH = "\u001b[>1u";
const POP = "\u001b[<u";
const LAST_HOME_ROW = "12. [메일] GitHub · Your pull request was merged";
const SIZE = { columns: 80, rows: 24 };

function started(tuiMode: TuiMode) {
  const child = ptyChild("run", SIZE, tuiMode, true);
  const ready = child.screen.waitFor(
    (text) =>
      text.includes(LAST_HOME_ROW) && text.includes("안 읽음") && child.screen.raw().includes(PUSH),
    "the home timeline with the kitty protocol pushed",
  );
  return { child, ready };
}

function expectPoppedOnce(raw: string) {
  expect(raw.split(PUSH)).toHaveLength(2);
  expect(raw.split(POP)).toHaveLength(2);
  expect(raw.indexOf(POP)).toBeGreaterThan(raw.indexOf(PUSH));
}

describe("kitty keyboard protocol in a real terminal that answers the query", () => {
  test(
    "is enabled without echoing the answer, makes Shift+Enter break the line, and is popped on /종료",
    async () => {
      const { child, ready } = started("regular");
      await ready;
      child.type("안녕");
      await child.screen.waitFor((text) => text.includes("> 안녕"), "안녕 in the editor");
      child.type(`${KEYS.shiftEnter}x`);
      await child.screen.waitFor(
        (text) => text.split("\n").some((line) => line.trimEnd() === "  x"),
        "x on the second editor row, under 안녕",
      );
      child.type(KEYS.enter);
      await child.screen.waitFor(
        (text) => text.split("\n").some((line) => line.trimEnd() === " x"),
        "the two-row user block above an empty editor",
      );
      child.type(`/종료${KEYS.enter}`);
      expect(await child.exited()).toBe(0);
      expectPoppedOnce(child.screen.raw());
      const lines = child.screen.content().map((line) => line.trimEnd());
      expect(lines.filter((line) => line.includes("?0u") || line.includes("^["))).toEqual([]);
      expect(lines.at(-1)).toBe("RESTORED raw=false");
    },
    PTY_TEST_TIMEOUT_MS,
  );

  for (const [tuiMode, name, leave, status] of [
    ["regular", "Ctrl+C", "\u001b[99;5u", 0],
    ["regular", "SIGTERM", "SIGTERM", 143],
    ["fullscreen", "/종료", `/종료${KEYS.enter}`, 0],
    ["fullscreen", "SIGTERM", "SIGTERM", 143],
  ] as const) {
    test(
      `${tuiMode}: ${name} pops the protocol and gives the shell back in cooked mode`,
      async () => {
        const { child, ready } = started(tuiMode);
        await ready;
        if (leave === "SIGTERM") child.proc.kill(leave);
        else child.type(leave);
        expect(await child.exited()).toBe(status);
        expectPoppedOnce(child.screen.raw());
        expect(child.screen.content().at(-1)?.trimEnd()).toBe("RESTORED raw=false");
      },
      PTY_TEST_TIMEOUT_MS,
    );
  }
});
