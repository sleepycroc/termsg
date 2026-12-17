import { afterEach, describe, expect, test } from "bun:test";
import type { TuiMode } from "../config/tui-mode.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { TerminalSize } from "./layout.ts";
import { INK_FULL_CLEAR, KEYS, runTui } from "./terminal.test-support.ts";
import { COLORS } from "./theme.ts";

const LAST_HOME_ROW = "12. [메일] GitHub · Your pull request was merged";
const REGULAR = { columns: 100, rows: 30 };
const ACCENT = Number.parseInt(COLORS.accent.slice(1), 16);

let running: ReturnType<typeof runTui> | undefined;

function launch(size: TerminalSize = REGULAR, mode: TuiMode = "regular") {
  running = runTui(
    createDemoAdapters(() => new Date("2026-12-15T21:30:00Z")),
    size,
    { demo: true, mode },
    true,
  );
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

type Tui = ReturnType<typeof launch>;

const list = (tui: Tui) => tui.live().list.map((row) => row.trimEnd());

async function ready(tui: Tui, prompt = ">") {
  await tui.waitFor(
    () => tui.screen.text().includes(LAST_HOME_ROW) && tui.inputLine() === prompt,
    "the home timeline above an idle editor",
  );
}

async function listFor(tui: Tui, keys: string, done: (rows: readonly string[]) => boolean) {
  tui.press(keys);
  await tui.waitFor(() => done(list(tui)), `the list after ${JSON.stringify(keys)}`);
  return list(tui);
}

const ALL = ["/문자", "/슬랙", "/메일", "/디코", "/카톡", "/인스타", "/검색", "/이전"];

describe("the list under the editor at 100x30", () => {
  test("/ lists the commands, → on the first, padded, then (1/16)", async () => {
    const tui = launch();
    await ready(tui);
    const rows = await listFor(tui, "/", (shown) => shown.length === 9);
    expect(rows.map((row) => row.slice(2).split(" ")[0])).toEqual([...ALL, "(1/16)"]);
    expect(rows[0]).toBe("→ /문자    문자 대화 목록 · sms, imessage");
    expect(rows[5]).toBe("  /인스타  인스타 대화 목록 · instagram, ig");
    const row = tui.screen.content().length - 2 - 9;
    expect(tui.screen.cell(row, 0)).toMatchObject({ chars: "→", foreground: ACCENT });
    expect(rows.every((line) => Bun.stringWidth(line) <= 99)).toBe(true);
  });

  test.each([
    ["/카", "→ /카톡  카톡 대화 목록 · kakao, kakaotalk"],
    ["/ka", "→ /카톡  카톡 대화 목록 · kakao, kakaotalk"],
    ["/zz", "  일치하는 명령 없음"],
  ])("%s narrows the list to %j", async (typed, first) => {
    const tui = launch();
    await ready(tui);
    expect(await listFor(tui, typed, (shown) => shown[0] === first)).toEqual([first]);
  });

  test("↓↓ then Enter runs /메일, the third item, as if typed; ↑ then recalls it", async () => {
    const tui = launch();
    await ready(tui);
    await listFor(tui, "/", (shown) => shown.length === 9);
    tui.press(KEYS.down);
    tui.press(KEYS.down);
    await tui.waitFor(() => list(tui)[2]?.startsWith("→ /메일") === true, "/메일 selected");
    tui.press(KEYS.enter);
    await tui.waitFor(() => tui.inputLine() === "[메일] >", "the mail screen");
    expect(tui.live().transcript.map((line) => line.trimEnd())).toContain(" /메일");
    expect(list(tui)).toEqual([]);
    tui.press(KEYS.up);
    await tui.waitFor(() => tui.inputLine() === "[메일] > /메일", "the recalled line");
  });

  test("Tab completes /검 to /검색 and the usage hint replaces the list", async () => {
    const tui = launch();
    await ready(tui);
    await listFor(tui, "/검", (shown) => shown[0]?.startsWith("→ /검색") === true);
    const rows = await listFor(tui, KEYS.tab, (shown) => shown[0]?.includes("<검색어>") === true);
    expect(rows).toEqual(["  /검색 <검색어> — 메시지 검색"]);
    expect(tui.inputLine()).toBe("> /검색");
    tui.press("회식");
    await tui.waitFor(() => tui.inputLine() === "> /검색 회식", "the query after one space");
  });

  test("Enter on /검색 fills /검색 and does not submit", async () => {
    const tui = launch();
    await ready(tui);
    await listFor(tui, "/검색", (shown) => shown[0]?.startsWith("→ /검색") === true);
    await listFor(tui, KEYS.enter, (shown) => shown[0]?.includes("<검색어>") === true);
    expect(tui.inputLine()).toBe("> /검색");
    expect(tui.live().transcript.map((line) => line.trimEnd())).not.toContain(" /검색");
  });

  test("Enter while only the no-match row shows submits the text, so the notice appears", async () => {
    const tui = launch();
    await ready(tui);
    await listFor(tui, "/zz", (shown) => shown[0] === "  일치하는 명령 없음");
    tui.press(KEYS.enter);
    await tui.waitFor(() => tui.screen.text().includes(" /zz") && tui.inputLine() === ">", "/zz");
    expect(list(tui)).toEqual([]);
  });

  test("Esc closes the list and the next character opens it again", async () => {
    const tui = launch();
    await ready(tui);
    await listFor(tui, "/", (shown) => shown.length === 9);
    await listFor(tui, KEYS.escape, (shown) => shown.length === 0);
    expect(tui.inputLine()).toBe("> /");
    expect(await listFor(tui, "카", (shown) => shown.length === 1)).toEqual([
      "→ /카톡  카톡 대화 목록 · kakao, kakaotalk",
    ]);
  });
});

test("at 80x12 the list is cut to 4 items and (1/16), the live region is 11 rows, nothing clears", async () => {
  const tui = launch({ columns: 80, rows: 12 });
  await ready(tui);
  const firstFrame = tui.screen.raw().length;
  const rows = await listFor(tui, "/", (shown) => shown.length === 5);
  expect(rows.map((row) => row.slice(2).split(" ")[0])).toEqual([...ALL.slice(0, 4), "(1/16)"]);
  const content = tui.screen.content();
  // The blank margin row, the top border, one editor row, the bottom border, 5 list rows, 2 footer lines.
  expect(content.at(-11)).toBe("");
  expect(content.at(-12)?.trimEnd()).toBe(LAST_HOME_ROW);
  await listFor(tui, KEYS.backspace, (shown) => shown.length === 0);
  expect(tui.screen.raw().slice(firstFrame)).not.toContain(INK_FULL_CLEAR);
});

test("fullscreen shows the same list above the footer, and the viewport shrinks for it", async () => {
  const tui = launch(REGULAR, "fullscreen");
  await ready(tui);
  const rows = await listFor(tui, "/", (shown) => shown.length === 9);
  expect(rows[0]).toBe("→ /문자    문자 대화 목록 · sms, imessage");
  const screen = tui.screen.lines().map((line) => line.trimEnd());
  expect(screen).toHaveLength(30);
  expect(screen.slice(-11, -2)).toEqual(rows);
  expect(screen.slice(0, 15).at(-1)).toBe(LAST_HOME_ROW);
});
