import { afterEach, describe, expect, test } from "bun:test";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { KEYS, runTui } from "./terminal.test-support.ts";

const SENT_AT = new Date("2026-12-15T21:30:00Z");

let running: ReturnType<typeof runTui> | undefined;

function launch() {
  running = runTui(createDemoAdapters(() => SENT_AT));
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const has = (text: string) => (frame: string) => frame.includes(text);

/** Both lines are on screen and `first` was printed above `second`. */
function expectAbove(frame: string, first: string, second: string) {
  const lines = frame.split("\n");
  expect(lines).toContain(first);
  expect(lines.indexOf(first)).toBeLessThan(lines.indexOf(second));
}

describe("demo play-through", () => {
  test("starts on the numbered, service-labelled home timeline", async () => {
    const tui = launch();
    const frame = await tui.waitFor(has("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    expect(frame).toContain("── 전체 대화 ──");
    expect(frame).toContain("2. [디코] 게임방 (4) · 11시 가능");
    expect(tui.inputLine()).toBe(">");
  });

  test("/카톡, 엄마, 안녕, /뒤로, /검색 회식 render list, chat prompt, sent line and results", async () => {
    const tui = launch();
    await tui.waitFor(has("1. [카톡] 엄마"), "the home timeline");

    tui.submit("/카톡");
    const list = await tui.waitFor(has("2. 대학동기방 (5) · 콜"), "the kakao list");
    expect(list).toContain("── 카톡 ──");
    expect(list).toContain("1. 엄마 (2) · 밥 먹었니");
    expect(tui.inputLine()).toBe("[카톡] >");

    tui.submit("엄마");
    const chat = await tui.waitFor(has("엄마 09:00  밥 먹었니"), "the chat history");
    expectAbove(chat, "[카톡] > 엄마", "── 카톡 · 엄마 ──");
    expect(tui.frame()).toContain("나 05:00  오늘 늦어요");
    expect(tui.inputLine()).toBe("[카톡 → 엄마] >");

    tui.submit("안녕");
    const sent = await tui.waitFor(has("나 21:30  안녕"), "the sent line");
    expect(sent.split("\n").filter((line) => line === "나 21:30  안녕")).toHaveLength(1);
    expectAbove(sent, "[카톡 → 엄마] > 안녕", "나 21:30  안녕");

    tui.submit("/뒤로");
    await tui.waitFor(() => tui.inputLine() === "[카톡] >", "the list prompt after /뒤로");

    tui.submit("/검색 회식");
    const results = await tui.waitFor(has("1. [카톡 · 대학동기방] 민수"), "the search results");
    expect(results).toContain("── 카톡 검색: 회식 ──");
    expect(results).toContain("1. [카톡 · 대학동기방] 민수 07:00  이번주 금요일 회식 어때?");
    expect(tui.inputLine()).toBe("[카톡 검색: 회식] >");
  });

  test("/종료 exits the app", async () => {
    const tui = launch();
    await tui.waitFor(has("1. [카톡] 엄마"), "the home timeline");
    tui.submit("/종료");
    await tui.exited;
  });

  test("Ctrl+C exits the app", async () => {
    const tui = launch();
    await tui.waitFor(has("1. [카톡] 엄마"), "the home timeline");
    tui.press(KEYS.ctrlC);
    await tui.exited;
  });
});

describe("input line editing", () => {
  test("edits Korean text in the middle with the arrow, Home and End keys", async () => {
    const tui = launch();
    await tui.waitFor(has("1. [카톡] 엄마"), "the home timeline");

    tui.press("안녕하세요");
    tui.press(KEYS.left + KEYS.left + KEYS.backspace);
    tui.press("반갑");
    tui.press(KEYS.home + "아 ");
    tui.press(KEYS.end + "!");
    await tui.waitFor(() => tui.inputLine() === "> 아 안녕반갑세요!", "the edited line");
  });

  test("up and down arrows never select or change anything", async () => {
    const tui = launch();
    await tui.waitFor(has("1. [카톡] 엄마"), "the home timeline");
    tui.press("엄\u001b[A\u001b[B마");
    await tui.waitFor(() => tui.inputLine() === "> 엄마", "the typed line");
  });
});
