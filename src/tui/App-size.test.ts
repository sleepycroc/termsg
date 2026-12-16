import { afterEach, describe, expect, test } from "bun:test";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { TOO_SMALL } from "./Frame.tsx";
import type { TerminalSize } from "./layout.ts";
import { KEYS, regions, runTui } from "./terminal.test-support.ts";

let running: ReturnType<typeof runTui> | undefined;

function launch(size: TerminalSize) {
  running = runTui(createDemoAdapters(), size);
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const homeShown = (frame: string) =>
  regions(frame).body.some((line) => line.startsWith("1. [카톡] 엄마"));

function expectFills(frame: string, size: TerminalSize, inputRows: number) {
  const { lines, input, last } = regions(frame);
  expect(lines).toHaveLength(size.rows);
  expect(lines.at(-(inputRows + 2))?.startsWith("╭")).toBe(true);
  expect(last.startsWith("╰")).toBe(true);
  expect(input).toHaveLength(inputRows);
  for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(size.columns);
}

describe("terminal size", () => {
  test("resizing smaller keeps the box at the bottom and the typed text intact", async () => {
    const tui = launch({ columns: 80, rows: 24 });
    await tui.waitFor(homeShown, "the home timeline");
    tui.press("엄마한테");
    await tui.waitFor(() => tui.inputLine() === "> 엄마한테", "the typed text");
    tui.resize(40, 12);
    const small = await tui.waitFor((f) => f.split("\n").length === 12, "the 40x12 frame");
    expectFills(small, { columns: 40, rows: 12 }, 1);
    expect(tui.inputLine()).toBe("> 엄마한테");
  });

  test("wrapped Korean input grows the box upward within the terminal", async () => {
    const tui = launch({ columns: 40, rows: 12 });
    await tui.waitFor(homeShown, "the home timeline");
    tui.press("가".repeat(20));
    const grown = await tui.waitFor((f) => regions(f).input.length === 2, "a two-row box");
    expectFills(grown, { columns: 40, rows: 12 }, 2);
    expect(regions(grown).input).toEqual([`> ${"가".repeat(17)}`, "가".repeat(3)]);
  });

  test("too small shows one line, and growing back restores the layout and the typed text", async () => {
    const tui = launch({ columns: 80, rows: 24 });
    await tui.waitFor(homeShown, "the home timeline");
    tui.resize(20, 5);
    await tui.waitFor((f) => f.trim() === TOO_SMALL, "the too-small line");
    tui.press("엄마");
    tui.resize(80, 24);
    const restored = await tui.waitFor(
      (f) => homeShown(f) && regions(f).input.join("") === "> 엄마",
      "the restored layout",
    );
    expectFills(restored, { columns: 80, rows: 24 }, 1);
  });
});
