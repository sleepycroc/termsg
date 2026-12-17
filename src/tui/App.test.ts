import { afterEach, describe, expect, test } from "bun:test";
import { noticeText } from "../core/labels.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { COLORS } from "./theme.ts";
import { KEYS, liveRegion, runTui } from "./terminal.test-support.ts";

const SENT_AT = new Date("2026-12-15T21:30:00Z");
/** Short enough that the play-through scrolls the first screens into the scrollback. */
const SIZE = { columns: 80, rows: 16 };
const USER_BG = Number.parseInt(COLORS.userMessageBg.slice(1), 16);

let running: ReturnType<typeof runTui> | undefined;

function launch(size = SIZE) {
  running = runTui(
    createDemoAdapters(() => SENT_AT),
    size,
    { demo: true, mode: "regular" },
  );
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

type Tui = ReturnType<typeof launch>;

const settled = (tui: Tui, text: string, prompt: string) =>
  tui.waitFor(
    () =>
      liveRegion(tui.screen).transcript.some((line) => line.includes(text)) &&
      tui.inputLine() === prompt &&
      liveRegion(tui.screen).footer.length === 2,
    `${JSON.stringify(text)} above ${JSON.stringify(prompt)}`,
  );

function inOrder(lines: readonly string[], texts: readonly string[]): readonly number[] {
  let from = 0;
  return texts.map((text) => {
    const index = lines.findIndex((line, row) => row >= from && line.trimEnd() === text);
    from = index + 1;
    return index;
  });
}

describe("demo play-through at 80x16", () => {
  test("every screen and every submitted line stay in the transcript in order", async () => {
    const tui = launch();
    await settled(tui, "1. [카톡] 엄마 (2) · 밥 먹었니", ">");
    tui.submit("/카톡");
    await settled(tui, "3. 김팀장 · 네 알겠습니다", "[카톡] >");
    tui.submit("엄마");
    await settled(tui, "엄마 09:00  밥 먹었니", "[카톡 → 엄마] >");
    tui.submit("안녕");
    await tui.waitFor(
      () =>
        tui.live().transcript.some((line) => line.trimEnd() === " 안녕") &&
        tui.live().top === "─".repeat(SIZE.columns - 1),
      "the 안녕 block and the settled send",
    );
    tui.submit("/뒤로");
    await settled(tui, "1. 엄마 · 안녕", "[카톡] >");
    tui.submit("/검색 회식");
    await settled(
      tui,
      "1. [카톡 · 대학동기방] 민수 07:00  이번주 금요일 회식 어때?",
      "[카톡 검색: 회식] >",
    );

    const lines = tui.screen.content();
    expect(lines.length).toBeGreaterThan(SIZE.rows * 3);
    const order = inOrder(lines, [
      "termsg 0.1.0",
      "1. [카톡] 엄마 (2) · 밥 먹었니",
      " /카톡",
      "카톡",
      "1. 엄마 (2) · 밥 먹었니",
      " 엄마",
      "카톡 · 엄마",
      "엄마 09:00  밥 먹었니",
      " 안녕",
      "카톡 · 엄마",
      "나 21:30  안녕",
      " /뒤로",
      "1. 엄마 · 안녕",
      " /검색 회식",
      "카톡 검색: 회식",
      "1. [카톡 · 대학동기방] 민수 07:00  이번주 금요일 회식 어때?",
    ]);
    expect(order).not.toContain(-1);
    expect(lines.filter((line) => /^나 .*안녕/.test(line))).toEqual(["나 21:30  안녕"]);

    for (const text of ["/카톡", "엄마", "안녕", "/뒤로", "/검색 회식"]) {
      const rows = lines.flatMap((line, row) => (line.trimEnd() === ` ${text}` ? [row] : []));
      expect(rows).toHaveLength(1);
      const [row = -1] = rows;
      for (const [y, x] of [
        [row - 1, 0],
        [row, 0],
        [row, SIZE.columns - 2],
        [row + 1, 0],
      ] as const) {
        expect(tui.screen.cell(y, x).background).toBe(USER_BG);
      }
      expect(tui.screen.cell(row, SIZE.columns - 1).background).toBeUndefined();
    }

    const live = tui.live();
    expect(lines.slice(-5)).toEqual([
      live.top,
      "[카톡 검색: 회식] > ",
      live.bottom,
      ...live.footer,
    ]);
    expect(live.top).toBe("─".repeat(SIZE.columns - 1));
    expect(live.bottom).toBe("─".repeat(SIZE.columns - 1));
    expect(live.footer[0]).toBe("카톡 검색: 회식 • 문자 · 슬랙 · 메일 · 디코 · 카톡 · 인스타");
    expect(live.footer[1]).toMatch(/^안 읽음 \d+ +termsg 0\.1\.0 demo$/);
    expect(lines.filter((line) => line.startsWith("─"))).toHaveLength(2);
    expect(lines.filter((line) => line.includes("termsg 0.1.0 demo"))).toHaveLength(1);
    for (const line of lines) expect(Bun.stringWidth(line)).toBeLessThan(SIZE.columns);
  });

  test("/종료 leaves the transcript without the editor or the footer", async () => {
    const tui = launch();
    await settled(tui, "1. [카톡] 엄마 (2) · 밥 먹었니", ">");
    tui.submit("/종료");
    expect(await tui.exited).toBe(0);
    await tui.screen.idle();
    const lines = tui.screen.content();
    expect(lines.at(-1)?.trimEnd()).toBe(" /종료");
    expect(lines.filter((line) => line.startsWith("─") || line.includes("안 읽음"))).toEqual([]);
  });
});

describe("editor", () => {
  test("edits Korean text in the middle with the arrow, Home and End keys", async () => {
    const tui = launch();
    await settled(tui, "1. [카톡] 엄마 (2) · 밥 먹었니", ">");
    tui.press("안녕하세요");
    tui.press(KEYS.left + KEYS.left + KEYS.backspace);
    tui.press("반갑");
    tui.press(KEYS.home + "아 ");
    tui.press(KEYS.end + "!");
    await tui.waitFor(() => tui.inputLine() === "> 아 안녕반갑세요!", "the edited line");
  });

  test("up and down recall the submitted line and then the draft, leaving the transcript as it is", async () => {
    const tui = launch({ columns: 80, rows: 10 });
    await settled(tui, "1. [카톡] 엄마 (2) · 밥 먹었니", ">");
    tui.submit("카톡");
    const hint = noticeText({ code: "commandHint", query: "카톡", command: "/카톡" });
    await settled(tui, hint, ">");
    const transcript = tui.live().transcript;

    tui.press(`초안${KEYS.home}${KEYS.up}`);
    await tui.waitFor(() => tui.inputLine() === "> 카톡", "the recalled line");
    expect(tui.live().transcript).toEqual(transcript);

    tui.press(KEYS.down);
    await tui.waitFor(() => tui.inputLine() === "> 초안", "the draft");
    expect(tui.live().transcript).toEqual(transcript);
  });

  test("up and down move by the rows the editor draws, one column narrower than the terminal", async () => {
    const tui = launch({ columns: 24, rows: 24 });
    await tui.waitFor(() => tui.live().footer.length === 2, "the editor");
    const digits = "0123456789".repeat(3);
    const rows = () => tui.live().input.map((row) => row.trimEnd());
    tui.press(digits);
    // The second row starts under the text, two columns in, and ends at column 11.
    await tui.waitFor(() => rows().length === 2, "the wrapped line");
    expect(rows()).toEqual([`> ${digits.slice(0, 21)}`, `  ${digits.slice(21)}`]);
    tui.press(`${KEYS.up}Z`);
    await tui.waitFor(
      () => rows()[0] === `> ${digits.slice(0, 9)}Z${digits.slice(9, 20)}`,
      "Z typed in the first row, under the column the cursor left",
    );
  });

  test("the cursor sits after Hangul at the end and in the middle of the line", async () => {
    const tui = launch();
    await settled(tui, "1. [카톡] 엄마 (2) · 밥 먹었니", ">");
    const inputRow = () => tui.screen.content().length - 4;
    tui.press("안녕하세요");
    await tui.waitFor(() => tui.screen.cursor().x === 12, "the cursor after 안녕하세요");
    expect(tui.screen.cursor().y).toBe(inputRow());
    tui.press(KEYS.left + KEYS.left);
    await tui.waitFor(() => tui.screen.cursor().x === 8, "the cursor after 안녕하");
    expect(tui.screen.cursor().y).toBe(inputRow());
  });
});
