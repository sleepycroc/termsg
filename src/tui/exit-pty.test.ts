import { describe, expect, test } from "bun:test";
import { ptyChild, PTY_TEST_TIMEOUT_MS, type ChildMode } from "./pty.test-support.ts";
import { CLEAR_ALL } from "./start.tsx";
import { KEYS } from "./terminal.test-support.ts";
import type { XtermMirror } from "./xterm-mirror.test-support.ts";

const LAST_HOME_ROW = "12. [메일] GitHub · Your pull request was merged";
const count = (text: string, part: string) => text.split(part).length - 1;

function started(mode: ChildMode, size = { columns: 80, rows: 24 }) {
  const child = ptyChild(mode, size);
  const ready = child.screen.waitFor(
    (text) => text.includes(LAST_HOME_ROW) && text.includes("안 읽음"),
    "the home timeline above the editor",
  );
  return { child, ready };
}

function expectShellAfterTranscript(screen: XtermMirror, lastLine: string, after: string) {
  const lines = screen.content().map((line) => line.trimEnd());
  expect(lines[0]).toBe("BEFORE");
  expect(lines.at(-1)).toBe(after);
  const last = lines.findLastIndex((line, row) => row < lines.length - 1 && line.trim() !== "");
  expect(lines[last]).toBe(lastLine);
  // A user block's background row, then the row the empty live region leaves.
  expect(lines.length - 1 - last).toBeLessThanOrEqual(3);
  expect(lines.filter((line) => line.includes("─") || line.includes("안 읽음"))).toEqual([]);
}

describe("leaving in a real terminal", () => {
  for (const [signal, status] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    test(
      `${signal} leaves the transcript and the next shell line, then exits with ${status}`,
      async () => {
        const { child, ready } = started("run");
        await ready;
        child.proc.kill(signal);
        expect(await child.exited()).toBe(status);
        expectShellAfterTranscript(child.screen, LAST_HOME_ROW, "RESTORED raw=false");
      },
      PTY_TEST_TIMEOUT_MS,
    );
  }

  for (const [name, keys, lastLine] of [
    ["/종료", `/종료${KEYS.enter}`, " /종료"],
    ["Ctrl+C", KEYS.ctrlC, LAST_HOME_ROW],
  ] as const) {
    test(
      `${name} leaves the transcript and the next shell line, then exits with 0`,
      async () => {
        const { child, ready } = started("run");
        await ready;
        child.type(keys);
        expect(await child.exited()).toBe(0);
        expectShellAfterTranscript(child.screen, lastLine, "RESTORED raw=false");
      },
      PTY_TEST_TIMEOUT_MS,
    );
  }

  test(
    "SIGTERM still exits with 143 when an adapter's close never settles",
    async () => {
      const { child, ready } = started("hang");
      await ready;
      child.proc.kill("SIGTERM");
      expect(await child.exited()).toBe(143);
      expectShellAfterTranscript(child.screen, LAST_HOME_ROW, "RESTORED raw=false");
    },
    PTY_TEST_TIMEOUT_MS,
  );

  test(
    "an unhandled rejection leaves the transcript and surfaces the error",
    async () => {
      const { child } = started("reject");
      const failed = "FAILED Error: late close raw=false";
      await child.screen.waitFor((text) => text.includes(failed), "the failure line");
      child.kill();
      await child.exited();
      const lines = child.screen.content();
      expect(lines.at(-1)).toBe(failed);
      expect(lines.filter((line) => line.includes("─") || line.includes("안 읽음"))).toEqual([]);
    },
    PTY_TEST_TIMEOUT_MS,
  );
});

describe("resizing a real terminal", () => {
  test(
    "100 → 60 → 100 columns leaves one editor, one footer and the whole transcript once",
    async () => {
      const { child, ready } = started("run", { columns: 100, rows: 30 });
      await ready;
      const steps = [
        ["/카톡", "3. 김팀장 · 네 알겠습니다"],
        ["엄마", "카톡 · 엄마"],
        ["안녕", " 안녕 "],
        ["/뒤로", "1. 엄마 · 안녕"],
        ["/검색 회식", "이번주 금요일 회식 어때?"],
      ] as const;
      for (const [line, shown] of steps) {
        child.type(`${line}${KEYS.enter}`);
        await child.screen.waitFor(
          (text) => text.includes(shown) && text.includes(` ${line}`) && text.includes("안 읽음"),
          line,
        );
      }
      const redrawn = (clears: number, columns: number) =>
        child.screen.waitFor(
          (text) =>
            count(child.screen.raw(), CLEAR_ALL) === clears &&
            text.includes("─".repeat(columns - 1)) &&
            text.includes(steps[4][1]) &&
            text.includes("안 읽음"),
          `the redraw at ${columns} columns`,
        );
      child.resize(60, 30);
      await redrawn(1, 60);
      child.resize(100, 30);
      await redrawn(2, 100);

      const text = child.screen.text();
      for (const [line] of steps) expect(count(text, `\n ${line} `)).toBe(1);
      const lines = child.screen.content().map((line) => line.trimEnd());
      // Message lines carry the local time of the child, so they are matched by their end.
      const outputs = [
        "1. 엄마 (2) · 밥 먹었니",
        "카톡 · 엄마",
        "  아빠가 전화하래",
        "1. 엄마 · 안녕",
        "카톡 검색: 회식",
        "  이번주 금요일 회식 어때?",
        LAST_HOME_ROW,
      ];
      const linesOf = (output: string) =>
        lines.filter((line) => (output.startsWith(" ") ? line.endsWith(output) : line === output));
      expect(Object.fromEntries(outputs.map((output) => [output, linesOf(output).length]))).toEqual(
        // The send's block repeats the chat title under its own user block.
        { ...Object.fromEntries(outputs.map((output) => [output, 1])), "카톡 · 엄마": 2 },
      );
      expect(lines.filter((line) => line.includes("─"))).toEqual(["─".repeat(99), "─".repeat(99)]);
      expect(count(text, "안 읽음")).toBe(1);
      for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThan(100);
      child.type(KEYS.ctrlC);
      expect(await child.exited()).toBe(0);
    },
    PTY_TEST_TIMEOUT_MS,
  );
});
