import { KEYS, runTui, seededAdapters } from "./terminal.test-support.ts";
import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterMap } from "../core/effects.ts";
import { chatId, messageId, type Message } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { TOO_SMALL } from "./Fullscreen.tsx";
import type { TerminalSize } from "./layout.ts";
import { COLORS } from "./theme.ts";

const SIZE = { columns: 80, rows: 16 };
const USER_BG = Number.parseInt(COLORS.userMessageBg.slice(1), 16);
const PAGE_UP = "\u001b[5~";
const PAGE_DOWN = "\u001b[6~";
const rule = (columns: number) => "─".repeat(columns - 1);

let running: ReturnType<typeof runTui> | undefined;

function launch(adapters: AdapterMap = demo(), size: TerminalSize = SIZE) {
  running = runTui(adapters, size, { demo: true, mode: "fullscreen" });
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const demo = () => createDemoAdapters(() => new Date("2026-12-15T21:30:00Z"));
type Tui = ReturnType<typeof launch>;

const rows = (tui: Tui) => tui.screen.lines().map((line) => line.trimEnd());
const shown = (tui: Tui, text: string) => rows(tui).some((line) => line === text);
const idle = (tui: Tui, prompt: string) =>
  tui.inputLine() === prompt && /^─+$/.test(tui.live().top);

async function page(tui: Tui, key: string) {
  const before = tui.live().transcript.join("\n");
  tui.press(key);
  await tui.waitFor(() => tui.live().transcript.join("\n") !== before, "the viewport to move");
}

const PLAY_THROUGH = [
  ["/카톡", (tui: Tui) => shown(tui, "3. 김팀장 · 네 알겠습니다")],
  ["엄마", (tui: Tui) => idle(tui, "[카톡 → 엄마] >")],
  ["안녕", (tui: Tui) => shown(tui, "나 21:30  안녕") && idle(tui, "[카톡 → 엄마] >")],
  ["/뒤로", (tui: Tui) => shown(tui, "1. 엄마 · 안녕")],
  ["/검색 회식", (tui: Tui) => idle(tui, "[카톡 검색: 회식] >")],
  ["/홈", (tui: Tui) => shown(tui, "12. [메일] GitHub · Your pull request was merged")],
  ["/슬랙", (tui: Tui) => idle(tui, "[슬랙] >")],
  ["1", (tui: Tui) => tui.inputLine().startsWith("[슬랙 → #")],
  ["/뒤로", (tui: Tui) => shown(tui, " /뒤로") && idle(tui, "[슬랙] >")],
] as const;

describe("fullscreen play-through at 80x16", () => {
  test("the viewport keeps every entry: PageUp reaches the first screens, the editor stays at the bottom", async () => {
    const tui = launch();
    await tui.waitFor(() => idle(tui, ">"), "the home timeline");
    for (const [line, done] of PLAY_THROUGH) {
      tui.submit(line);
      await tui.waitFor(() => done(tui), line);
    }

    const bottom = (lines: readonly string[]) => lines.slice(-5);
    const final = rows(tui);
    expect(final).toHaveLength(SIZE.rows);
    expect(bottom(final)).toEqual([
      rule(80),
      "[슬랙] >",
      rule(80),
      "슬랙 • 문자 · 슬랙 · 메일 · 디코 · 카톡 · 인스타",
      expect.stringMatching(/^안 읽음 \d+ +termsg 0\.1\.0 demo$/),
    ]);
    expect(tui.screen.cursor()).toEqual({ x: 9, y: SIZE.rows - 4 });

    await page(tui, PAGE_UP);
    await page(tui, PAGE_UP);
    expect(bottom(rows(tui))).toEqual(bottom(final));
    for (let presses = 0; !shown(tui, " /카톡") && presses < 20; presses += 1) {
      await page(tui, PAGE_UP);
    }
    const row = rows(tui).indexOf(" /카톡");
    expect(row).toBeGreaterThanOrEqual(0);
    for (const x of [0, SIZE.columns - 2]) expect(tui.screen.cell(row, x).background).toBe(USER_BG);
    expect(bottom(rows(tui))).toEqual(bottom(final));
    expect(rows(tui)).toHaveLength(SIZE.rows);

    while (!shown(tui, "termsg 0.1.0")) await page(tui, PAGE_UP);
    expect(rows(tui)[1]).toBe("termsg 0.1.0");

    while (rows(tui).join("\n") !== final.join("\n")) await page(tui, PAGE_DOWN);
    expect(tui.live().bottom).toBe(rule(80));
  });

  test("↑ recalls the last line and leaves the viewport where it is", async () => {
    const tui = launch();
    await tui.waitFor(() => idle(tui, ">"), "the home timeline");
    tui.submit("/카톡");
    await tui.waitFor(() => idle(tui, "[카톡] >"), "the kakao list");
    const transcript = tui.live().transcript;
    tui.press(KEYS.up);
    await tui.waitFor(() => tui.inputLine() === "[카톡] > /카톡", "the recalled line");
    expect(tui.live().transcript).toEqual(transcript);
  });
});

const kakaoMessage = (id: string, sender: string, text: string): Message => ({
  service: "kakao",
  chatId: chatId(id),
  id: messageId(`${id}-${text}`),
  sender,
  fromMe: false,
  text,
  sentAt: new Date("2026-12-15T22:00:00Z"),
});

describe("scrolled up", () => {
  test("new entries keep the view and count as 새 메시지 until PageDown reaches them", async () => {
    const messages = Array.from({ length: 12 }, (_, minute) => ({
      sender: "엄마",
      text: `메시지 ${minute}`,
      minute,
    }));
    const { adapters, emit } = seededAdapters({
      kakao: [
        { title: "엄마", unread: 0, messages },
        { title: "아빠", unread: 0, messages: [{ sender: "아빠", text: "주말에 와", minute: 1 }] },
      ],
    });
    const tui = launch(adapters, { columns: 40, rows: 12 });
    await tui.waitFor(() => idle(tui, ">"), "the home timeline");
    tui.submit("엄마");
    await tui.waitFor(() => shown(tui, "엄마 00:11  메시지 11"), "the chat");
    await page(tui, PAGE_UP);
    const view = tui.live().transcript;

    emit({ type: "message", message: kakaoMessage("kakao-1", "엄마", "늦지 마") });
    await tui.waitFor(() => tui.live().bottom.includes("↓ 새 메시지 1"), "one new entry");
    emit({ type: "message", message: kakaoMessage("kakao-2", "아빠", "전화해") });
    await tui.waitFor(() => tui.live().bottom.includes("↓ 새 메시지 2"), "two new entries");
    expect(tui.live().bottom).toMatch(/^─── ↓ 새 메시지 2 ─+$/);
    expect(tui.live().transcript).toEqual(view);

    // The two entries added four rows, so one page down stops short of the newest rows.
    await page(tui, PAGE_DOWN);
    expect(tui.live().bottom).toMatch(/^─── ↓ 새 메시지 2 ─+$/);
    await page(tui, PAGE_DOWN);
    expect(tui.live().bottom).toBe(rule(40));
    expect(rows(tui).at(-7)).toBe("[카톡 아빠] 아빠: 전화해");
  });
});

describe("terminal size", () => {
  test("a resize lays the viewport out again; too small shows one line until it grows back", async () => {
    const tui = launch();
    await tui.waitFor(() => idle(tui, ">"), "the home timeline");
    tui.press("엄마한테");
    tui.resize(50, 12);
    await tui.waitFor(
      () => rows(tui).length === 12 && tui.live().top === rule(50) && idle(tui, "> 엄마한테"),
      "the 50x12 layout",
    );
    expect(rows(tui).at(-4)).toBe("> 엄마한테");
    for (const line of rows(tui)) expect(Bun.stringWidth(line)).toBeLessThan(50);

    tui.resize(30, 5);
    await tui.waitFor(() => tui.screen.text().trim() === TOO_SMALL, "the too-small line");
    tui.resize(80, 16);
    await tui.waitFor(
      () =>
        idle(tui, "> 엄마한테") && shown(tui, "12. [메일] GitHub · Your pull request was merged"),
      "the restored layout",
    );
    expect(rows(tui)).toHaveLength(16);
  });
});
