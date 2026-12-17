import { afterEach, describe, expect, test } from "bun:test";
import type { TuiMode } from "../config/tui-mode.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { TerminalSize } from "./layout.ts";
import { KEYS, runTui } from "./terminal.test-support.ts";
import { graphemes } from "./wrap.ts";

/**
 * Ink's full clear of the primary screen: cursor home, then erase down. It is
 * `homeAndEraseDown` in node_modules/ink/build/ink.js, which the package does not export.
 */
const INK_FULL_CLEAR = "\u001b[1;1H\u001b[J";
const LAST_HOME_ROW = "12. [메일] GitHub · Your pull request was merged";
const rule = (columns: number) => "─".repeat(columns - 1);
const lines = (count: number) => Array.from({ length: count }, (_, index) => `줄${index + 1}`);
const drawn = (texts: readonly string[]) =>
  texts.map((text, index) => (index === 0 ? `> ${text}` : `  ${text}`));

let running: ReturnType<typeof runTui> | undefined;

function launch(size: TerminalSize, mode: TuiMode = "regular") {
  running = runTui(createDemoAdapters(), size, { demo: true, mode }, true);
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

type Tui = ReturnType<typeof launch>;

const editorRows = (tui: Tui) => tui.live().input.map((row) => row.trimEnd());

async function ready(tui: Tui) {
  await tui.waitFor(
    () => tui.screen.text().includes(LAST_HOME_ROW) && tui.inputLine() === ">",
    "the home timeline above an idle editor",
  );
}

async function typeLines(tui: Tui, count: number) {
  for (const [index, text] of lines(count).entries()) {
    tui.press(index === 0 ? text : KEYS.shiftEnter + text);
  }
  await tui.waitFor(() => editorRows(tui).at(-1) === `  줄${count}`, `line ${count} typed`);
}

describe("regular mode", () => {
  test("8 lines at 80x24 show all 8 rows with no more label, above the border and the footer", async () => {
    const tui = launch({ columns: 80, rows: 24 });
    await ready(tui);
    const firstFrame = tui.screen.raw().length;
    await typeLines(tui, 8);
    const live = tui.live();
    expect(editorRows(tui)).toEqual(drawn(lines(8)));
    expect([live.top, live.bottom]).toEqual([rule(80), rule(80)]);
    expect(tui.screen.content().slice(-12)).toEqual([
      live.top,
      ...live.input,
      live.bottom,
      ...live.footer,
    ]);
    expect(tui.screen.raw().slice(firstFrame)).not.toContain(INK_FULL_CLEAR);
  });

  test("10 lines at 80x12 show 6 rows and ↑ 4 more in a live region of 11 rows, and never fully clear", async () => {
    const tui = launch({ columns: 80, rows: 12 });
    await ready(tui);
    const firstFrame = tui.screen.raw().length;
    await typeLines(tui, 10);
    expect(editorRows(tui)).toEqual(drawn(lines(10)).slice(4));
    expect(tui.live().top).toMatch(/^─── ↑ 4 more ─+$/);
    expect(tui.live().bottom).toBe(rule(80));
    const content = tui.screen.content();
    // The blank margin row, the top border, 6 rows, the bottom border and 2 footer lines.
    expect(content.at(-11)).toBe("");
    expect(content.at(-10)).toBe(tui.live().top);
    expect(content.at(-12)?.trimEnd()).toBe(LAST_HOME_ROW);
    expect(tui.screen.cursor()).toEqual({ x: 6, y: content.length - 4 });
    // Ink clears the screen when a frame as tall as the terminal is followed by a shorter one.
    const lastSixLines = "\n줄5\n줄6\n줄7\n줄8\n줄9\n줄10";
    tui.press(KEYS.backspace.repeat(graphemes(lastSixLines).length));
    await tui.waitFor(() => tui.live().input.length === 4, "four rows left");
    expect(editorRows(tui)).toEqual(drawn(lines(4)));
    expect(tui.screen.raw().slice(firstFrame)).not.toContain(INK_FULL_CLEAR);
  });

  test("a resize recomputes the limit: 8 lines show 6 rows at 80x12 and all 8 again at 80x24", async () => {
    const tui = launch({ columns: 80, rows: 24 });
    await ready(tui);
    await typeLines(tui, 8);
    tui.resize(80, 12);
    await tui.waitFor(() => tui.live().input.length === 6, "six rows at 80x12");
    expect(tui.live().top).toMatch(/^─── ↑ 2 more ─+$/);
    expect(editorRows(tui)).toEqual(drawn(lines(8)).slice(2));
    tui.resize(80, 24);
    await tui.waitFor(() => tui.live().input.length === 8, "eight rows at 80x24");
    expect(tui.live().top).toBe(rule(80));
    expect(editorRows(tui)).toEqual(drawn(lines(8)));
  });
});

describe("fullscreen mode", () => {
  test("8 lines at 80x24 show all 8 rows, and the viewport shrinks above them", async () => {
    const tui = launch({ columns: 80, rows: 24 }, "fullscreen");
    await ready(tui);
    await typeLines(tui, 8);
    expect(editorRows(tui)).toEqual(drawn(lines(8)));
    expect(tui.live().top).toBe(rule(80));
    const screen = tui.screen.lines().map((line) => line.trimEnd());
    expect(screen).toHaveLength(24);
    expect(screen.slice(0, 11).at(-1)).toBe(LAST_HOME_ROW);
  });

  test("at the cap one transcript row stays in view above the editor", async () => {
    const tui = launch({ columns: 80, rows: 12 }, "fullscreen");
    await ready(tui);
    await typeLines(tui, 10);
    expect(editorRows(tui)).toEqual(drawn(lines(10)).slice(4));
    expect(tui.live().top).toMatch(/^─── ↑ 4 more ─+$/);
    const screen = tui.screen.lines().map((line) => line.trimEnd());
    expect(screen.slice(0, 3)).toEqual([LAST_HOME_ROW, "", tui.live().top]);
  });
});
