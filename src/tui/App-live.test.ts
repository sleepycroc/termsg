import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterMap } from "../core/effects.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { TerminalSize } from "./layout.ts";
import { CLEAR_ALL } from "./start.tsx";
import { KEYS, runTui } from "./terminal.test-support.ts";

let running: ReturnType<typeof runTui> | undefined;

function launch(adapters: AdapterMap = createDemoAdapters(), size: TerminalSize = SIZE) {
  running = runTui(adapters, size);
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const SIZE = { columns: 40, rows: 12 };
const HOME = "1. [카톡] 엄마 (2) · 밥 먹었니";
const rule = (columns: number) => "─".repeat(columns - 1);
const count = (text: string, part: string) => text.split(part).length - 1;

type Tui = ReturnType<typeof launch>;

const ready = (tui: Tui, columns = SIZE.columns) =>
  tui.waitFor(
    () =>
      tui.live().transcript.some((line) => line.includes("1. [카톡] 엄마")) &&
      tui.live().top === rule(columns),
    "the home timeline above an idle editor",
  );

describe("working status", () => {
  test("the top border shows 불러오는 중… while a load is pending, then the plain border", async () => {
    const release = Promise.withResolvers<void>();
    const adapters = new Map(createDemoAdapters());
    const kakao = adapters.get("kakao");
    if (kakao === undefined) throw new Error("no demo kakao adapter");
    adapters.set("kakao", {
      ...kakao,
      listChats: async () => {
        await release.promise;
        return kakao.listChats();
      },
    });
    const tui = launch(adapters, { columns: 80, rows: 24 });
    await tui.waitFor(() => tui.live().top.includes("불러오는 중…"), "the loading border");
    expect(tui.live().top).toMatch(/^─── [⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] 불러오는 중… ─+$/);
    expect(Bun.stringWidth(tui.live().top)).toBe(79);
    release.resolve();
    await ready(tui, 80);
  });
});

describe("editor height", () => {
  test("wrapped input grows to 12 - 6 rows, then scrolls with ↑ N more and ↓ N more", async () => {
    const tui = launch();
    await ready(tui);
    tui.press("가".repeat(40));
    // "> " and 18 syllables fill the first 39-column row, and 18 fit after each row's indent.
    await tui.waitFor(() => tui.live().input.length === 3, "a three-row editor");
    expect(tui.live().top).toBe(rule(40));
    tui.press("가".repeat(100));
    await tui.waitFor(() => tui.live().top.includes("↑"), "the hidden rows above");
    expect(tui.live().input).toHaveLength(6);
    expect(tui.live().top).toMatch(/^─── ↑ 2 more ─+$/);
    expect(tui.live().bottom).toBe(rule(40));
    tui.press(KEYS.home);
    await tui.waitFor(() => tui.live().bottom.includes("↓"), "the hidden rows below");
    expect(tui.live().top).toBe(rule(40));
    expect(tui.live().bottom).toMatch(/^─── ↓ 2 more ─+$/);
    expect(tui.live().input[0]).toStartWith(">");
  });
});

describe("resize", () => {
  test("several resizes in one tick clear the terminal once and print the transcript again", async () => {
    const tui = launch(createDemoAdapters(), { columns: 80, rows: 24 });
    await ready(tui, 80);
    tui.submit("/카톡");
    await tui.waitFor(() => tui.screen.text().includes("3. 김팀장 · 네 알겠습니다"), "the list");
    const before = tui.screen.raw().length;
    tui.resize(70, 24);
    tui.resize(50, 24);
    tui.resize(60, 24);
    await tui.waitFor(
      () => tui.screen.raw().slice(before).includes(CLEAR_ALL) && tui.live().top === rule(60),
      "the redraw at 60 columns",
    );
    await tui.waitFor(
      () => tui.live().transcript.some((line) => line.includes("3. 김팀장")),
      "the reprinted transcript",
    );
    expect(count(tui.screen.raw().slice(before), CLEAR_ALL)).toBe(1);
    const text = tui.screen.text();
    expect(count(text, HOME)).toBe(1);
    expect(count(text, "termsg 0.1.0")).toBe(2);
    expect(count(text, "안 읽음")).toBe(1);
    for (const line of tui.screen.content()) expect(Bun.stringWidth(line)).toBeLessThan(60);
  });

  test("a height-only change keeps the scrollback and redraws only the live region", async () => {
    const tui = launch(createDemoAdapters(), { columns: 80, rows: 24 });
    await ready(tui, 80);
    const before = tui.screen.raw().length;
    tui.resize(80, 14);
    // A redraw step would be scheduled with setImmediate during the resize, so it runs first.
    await new Promise<void>((resolve) => setImmediate(resolve));
    tui.press("x");
    await tui.waitFor(() => tui.inputLine() === "> x", "a later frame with the typed x");
    await ready(tui, 80);
    expect(tui.screen.raw().slice(before)).not.toContain(CLEAR_ALL);
    expect(count(tui.screen.text(), HOME)).toBe(1);
    expect(count(tui.screen.text(), "안 읽음")).toBe(1);
  });
});
