import { afterEach, describe, expect, test } from "bun:test";
import { noticeText } from "../core/labels.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { KEYS, regions, runTui } from "./terminal.test-support.ts";

const SENT_AT = new Date("2026-12-15T21:30:00Z");
const SIZE = { columns: 80, rows: 24 };

let running: ReturnType<typeof runTui> | undefined;

function launch(size = SIZE) {
  running = runTui(
    createDemoAdapters(() => SENT_AT),
    size,
  );
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const bodyHas = (text: string) => (frame: string) => regions(frame).body.includes(text);

/** The frame fills the terminal and the input box holds its last rows. */
function expectBoxAtBottom(frame: string, inputRows = 1) {
  const { lines, input, last } = regions(frame);
  expect(lines).toHaveLength(SIZE.rows);
  expect(lines.at(-(inputRows + 2))?.startsWith("╭")).toBe(true);
  expect(last.startsWith("╰")).toBe(true);
  expect(input).toHaveLength(inputRows);
}

describe("demo play-through at 80x24", () => {
  test("starts on the home timeline under its header with an empty input box", async () => {
    const tui = launch();
    const frame = await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    expect(regions(frame).header).toBe("전체 대화");
    expect(regions(frame).body).toContain("2. [디코] 게임방 (4) · 11시 가능");
    expectBoxAtBottom(frame);
    expect(tui.inputLine()).toBe(">");
  });

  test("/카톡, 엄마, 안녕, /뒤로, /검색 회식 each replace the body under a new header", async () => {
    const tui = launch();
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");

    tui.submit("/카톡");
    const list = await tui.waitFor(bodyHas("2. 대학동기방 (5) · 콜"), "the kakao list");
    expect(regions(list).header).toBe("카톡");
    expect(regions(list).body).not.toContain("2. [디코] 게임방 (4) · 11시 가능");
    expect(tui.inputLine()).toBe("[카톡] >");
    expectBoxAtBottom(list);

    tui.submit("엄마");
    const chat = await tui.waitFor(bodyHas("엄마 09:00  밥 먹었니"), "the chat history");
    expect(regions(chat).header).toBe("카톡 · 엄마");
    expect(regions(chat).body).not.toContain("2. 대학동기방 (5) · 콜");
    expect(regions(chat).body).toContain("나 05:00  오늘 늦어요");
    expect(tui.inputLine()).toBe("[카톡 → 엄마] >");

    tui.submit("안녕");
    const sent = await tui.waitFor(bodyHas("나 21:30  안녕"), "the sent line");
    const sentBody = regions(sent).body;
    expect(sentBody.filter((line) => line.includes("안녕"))).toEqual(["나 21:30  안녕"]);
    expect(tui.inputLine()).toBe("[카톡 → 엄마] >");
    expectBoxAtBottom(sent);

    tui.submit("/뒤로");
    const back = await tui.waitFor((f) => regions(f).header === "카톡", "the list after /뒤로");
    expect(tui.inputLine()).toBe("[카톡] >");
    expectBoxAtBottom(back);

    tui.submit("/검색 회식");
    const results = await tui.waitFor(
      bodyHas("1. [카톡 · 대학동기방] 민수 07:00  이번주 금요일 회식 어때?"),
      "the search results",
    );
    expect(regions(results).header).toBe("카톡 검색: 회식");
    expect(tui.inputLine()).toBe("[카톡 검색: 회식] >");
    expectBoxAtBottom(results);
  });

  test("카톡 typed at home shows the /카톡 hint, and the next submitted line clears it", async () => {
    const tui = launch();
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("카톡");
    const hint = noticeText({ code: "commandHint", query: "카톡", command: "/카톡" });
    const noted = await tui.waitFor((f) => regions(f).status === hint, "the command hint");
    expect(regions(noted).body).toContain("1. [카톡] 엄마 (2) · 밥 먹었니");
    tui.submit("/카톡");
    const list = await tui.waitFor(bodyHas("1. 엄마 (2) · 밥 먹었니"), "the kakao list");
    expect(regions(list).status).toBe("");
  });

  test("/종료 exits the app", async () => {
    const tui = launch();
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("/종료");
    await tui.exited;
  });

  test("Ctrl+C exits the app", async () => {
    const tui = launch();
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.press(KEYS.ctrlC);
    await tui.exited;
  });
});

describe("input box editing", () => {
  test("edits Korean text in the middle with the arrow, Home and End keys", async () => {
    const tui = launch();
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");

    tui.press("안녕하세요");
    tui.press(KEYS.left + KEYS.left + KEYS.backspace);
    tui.press("반갑");
    tui.press(KEYS.home + "아 ");
    tui.press(KEYS.end + "!");
    await tui.waitFor(() => tui.inputLine() === "> 아 안녕반갑세요!", "the edited line");
  });

  test("up and down recall the submitted line and then the draft, leaving the list as it is", async () => {
    const tui = launch({ columns: 80, rows: 10 });
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("카톡");
    const hint = noticeText({ code: "commandHint", query: "카톡", command: "/카톡" });
    const list = await tui.waitFor((f) => regions(f).status === hint, "the command hint");

    // The list overflows this terminal, so a scrolling key would change the body.
    tui.press(KEYS.pageDown);
    await tui.waitFor(
      (f) => regions(f).body.join() !== regions(list).body.join(),
      "the list scrolled",
    );
    tui.press(KEYS.pageUp);
    await tui.waitFor(
      (f) => regions(f).body.join() === regions(list).body.join(),
      "the list back at the top",
    );

    tui.press(`초안${KEYS.home}${KEYS.up}`);
    const recalled = await tui.waitFor(() => tui.inputLine() === "> 카톡", "the recalled line");
    expect(regions(recalled).header).toBe(regions(list).header);
    expect(regions(recalled).body).toEqual(regions(list).body);

    tui.press(KEYS.down);
    const draft = await tui.waitFor(() => tui.inputLine() === "> 초안", "the draft");
    expect(regions(draft).header).toBe(regions(list).header);
    expect(regions(draft).body).toEqual(regions(list).body);
  });

  test("up and down move by the rows the input box draws, wrapped two columns inside each side", async () => {
    const tui = launch({ columns: 24, rows: 24 });
    await tui.waitFor((f) => regions(f).header === "전체 대화", "the home timeline");
    const digits = "0123456789".repeat(3);
    tui.press(digits);
    await tui.waitFor(() => tui.inputLine() === `> ${digits}`, "the wrapped line");
    expect(tui.screen().input).toEqual([`> ${digits.slice(0, 18)}`, digits.slice(18)]);
    tui.press(`${KEYS.up}Z`);
    await tui.waitFor(
      () => tui.inputLine() === `> ${digits.slice(0, 10)}Z${digits.slice(10)}`,
      "Z typed in the first row",
    );
  });
});
