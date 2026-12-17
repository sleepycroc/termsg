import { afterEach, describe, expect, test } from "bun:test";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { TerminalSize } from "./layout.ts";
import { KEYS, runTui } from "./terminal.test-support.ts";

const CHAT_PROMPT = "[카톡 → 엄마] >";
const SEARCH_PROMPT = "[카톡 검색: 회식] >";
const TEXT_COLUMN = Bun.stringWidth(`${CHAT_PROMPT} `);
const INDENT = " ".repeat(TEXT_COLUMN);

let running: ReturnType<typeof runTui> | undefined;

function launch(size: TerminalSize = { columns: 80, rows: 24 }) {
  running = runTui(createDemoAdapters(), size, { demo: true, mode: "regular" }, true);
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

type Tui = ReturnType<typeof launch>;

const editorRows = (tui: Tui) => tui.live().input.map((row) => row.trimEnd());
/** Screen row of the `index`-th editor row; the bottom border and the footer follow the last. */
const screenRow = (tui: Tui, index: number) =>
  tui.screen.content().length - 3 - tui.live().input.length + index;

async function open(tui: Tui, lines: readonly string[], prompt: string) {
  await tui.waitFor(() => tui.inputLine() === ">", "the home timeline");
  for (const [index, line] of lines.entries()) {
    tui.submit(line);
    const expected = index === lines.length - 1 ? prompt : undefined;
    await tui.waitFor(
      () =>
        /^─+$/.test(tui.live().top) &&
        (expected === undefined ? tui.inputLine().startsWith("[") : tui.inputLine() === expected),
      line,
    );
  }
}

const openMom = (tui: Tui) => open(tui, ["/카톡", "엄마"], CHAT_PROMPT);

describe("hanging indent in a chat at 80 columns", () => {
  test("안녕, Shift+Enter, 잘 지내? starts the second row where 안녕 starts, with the cursor after it", async () => {
    const tui = launch();
    await openMom(tui);
    tui.press("안녕");
    await tui.waitFor(() => tui.inputLine() === `${CHAT_PROMPT} 안녕`, "안녕");
    tui.press(KEYS.shiftEnter);
    await tui.waitFor(() => editorRows(tui).length === 2, "an empty second row");
    expect(tui.screen.cursor()).toEqual({ x: TEXT_COLUMN, y: screenRow(tui, 1) });

    tui.press("잘 지내?");
    await tui.waitFor(() => editorRows(tui)[1] === `${INDENT}잘 지내?`, "the indented row");
    expect(tui.screen.cell(screenRow(tui, 0), TEXT_COLUMN).chars).toBe("안");
    expect(tui.screen.cell(screenRow(tui, 1), TEXT_COLUMN).chars).toBe("잘");
    expect(tui.screen.cursor()).toEqual({
      x: TEXT_COLUMN + Bun.stringWidth("잘 지내?"),
      y: screenRow(tui, 1),
    });
  });

  test("a continuation row filled exactly puts the cursor on the next row at the indent", async () => {
    const tui = launch();
    await openMom(tui);
    // 79 columns less the indent leave 63 for the text.
    tui.press(`안녕${KEYS.shiftEnter}${"a".repeat(63)}`);
    await tui.waitFor(() => editorRows(tui).length === 3, "the row after the full one");
    expect(editorRows(tui).slice(1)).toEqual([INDENT + "a".repeat(63), ""]);
    expect(tui.screen.cursor()).toEqual({ x: TEXT_COLUMN, y: screenRow(tui, 2) });
  });

  test("a long Hangul line wraps into rows that start at the same column", async () => {
    const tui = launch();
    await openMom(tui);
    const text = "가나다라마바사아자차".repeat(8);
    tui.press(text);
    // 31 syllables fit on each row: 80 make rows of 31, 31 and 18.
    await tui.waitFor(() => editorRows(tui).length === 3, "three rows");
    expect(editorRows(tui)).toEqual([
      `${CHAT_PROMPT} ${text.slice(0, 31)}`,
      INDENT + text.slice(31, 62),
      INDENT + text.slice(62),
    ]);
    for (const index of [1, 2]) {
      expect(tui.screen.cell(screenRow(tui, index), TEXT_COLUMN - 1).chars).toBe(" ");
      expect(tui.screen.cell(screenRow(tui, index), TEXT_COLUMN).chars).not.toBe(" ");
    }
    expect(tui.screen.cursor()).toEqual({ x: TEXT_COLUMN + 36, y: screenRow(tui, 2) });
  });
});

test("at 24 columns a search label leaves too little room, so continuation rows start at column 0", async () => {
  const tui = launch({ columns: 24, rows: 24 });
  await open(tui, ["/카톡", "/검색 회식"], SEARCH_PROMPT);
  tui.press("abcdefghij");
  await tui.waitFor(() => editorRows(tui).length === 2, "the wrapped line");
  expect(editorRows(tui)).toEqual([`${SEARCH_PROMPT} abc`, "defghij"]);
});
