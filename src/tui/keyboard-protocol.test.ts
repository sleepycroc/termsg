import { afterEach, describe, expect, test } from "bun:test";
import type { TuiMode } from "../config/tui-mode.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { within } from "./pty.test-support.ts";
import { KEYS, KITTY_QUERY, runTui } from "./terminal.test-support.ts";

const PUSH = "\u001b[>1u";
const POP = "\u001b[<u";
const KITTY = {
  ctrlA: "\u001b[97;5u",
  ctrlC: "\u001b[99;5u",
  ctrlE: "\u001b[101;5u",
} as const;
const PAGE_UP = "\u001b[5~";
const LAST_HOME_ROW = "12. [메일] GitHub · Your pull request was merged";

let running: ReturnType<typeof runTui> | undefined;

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

function launch(mode: TuiMode, kitty: boolean, size = { columns: 80, rows: 24 }) {
  running = runTui(
    createDemoAdapters(() => new Date("2026-12-15T21:30:00Z")),
    size,
    { demo: true, mode },
    kitty,
  );
  return running;
}

type Tui = ReturnType<typeof launch>;

const homeShown = (tui: Tui) =>
  tui.waitFor(
    (text) => text.includes(LAST_HOME_ROW) && tui.inputLine() === ">",
    "the home timeline above the editor",
  );

const enabled = (tui: Tui) =>
  tui.waitFor(() => tui.screen.raw().includes(PUSH), "the kitty protocol to be pushed");

/** Whatever follows the pop draws nothing: only control sequences and line breaks. */
function expectPoppedAfterLastFrame(raw: string) {
  expect(raw.split(PUSH)).toHaveLength(2);
  expect(raw.split(POP)).toHaveLength(2);
  const after = raw.slice(raw.indexOf(POP) + POP.length);
  const [head = "", ...sequences] = after.split("\u001b");
  const drawn = sequences.map((part) => part.replace(/^\[[0-9;?<>=]*[A-Za-z~]/, ""));
  expect([head, ...drawn].join("").trim()).toBe("");
}

const EXITS = [
  ["/종료", (tui: Tui) => tui.press(`/종료${KEYS.enter}`), 0],
  ["Ctrl+C", (tui: Tui) => tui.press(KITTY.ctrlC), 0],
  ["SIGTERM", () => process.emit("SIGTERM", "SIGTERM"), 143],
] as const;

describe("kitty keyboard protocol", () => {
  for (const mode of ["regular", "fullscreen"] as const) {
    for (const [name, exit, status] of EXITS) {
      test(`${mode}: enabled when the terminal answers, popped after the last frame on ${name}`, async () => {
        const tui = launch(mode, true);
        await enabled(tui);
        await homeShown(tui);
        exit(tui);
        expect(await within(tui.exited, "the app to exit")).toBe(status);
        running = undefined;
        await tui.screen.idle();
        expectPoppedAfterLastFrame(tui.screen.raw());
      });
    }
  }

  test("with the protocol on, typing, Korean, Ctrl+A/E, arrows and Enter work as before", async () => {
    const tui = launch("regular", true);
    await enabled(tui);
    await homeShown(tui);
    tui.press("안녕하세요");
    await tui.waitFor(() => tui.inputLine() === "> 안녕하세요", "the typed text");
    tui.press(`${KITTY.ctrlA}X`);
    await tui.waitFor(() => tui.inputLine() === "> X안녕하세요", "X at the line start");
    tui.press(`${KITTY.ctrlE}Y`);
    await tui.waitFor(() => tui.inputLine() === "> X안녕하세요Y", "Y at the line end");
    tui.press(`${KEYS.left}${KEYS.left}Z`);
    await tui.waitFor(() => tui.inputLine() === "> X안녕하세Z요Y", "Z after two lefts");
    tui.press(KEYS.enter);
    await tui.waitFor(
      () => tui.live().transcript.some((line) => line.trimEnd() === " X안녕하세Z요Y"),
      "the submitted block",
    );
    expect(tui.inputLine()).toBe(">");
    tui.press(KEYS.up);
    await tui.waitFor(() => tui.inputLine() === "> X안녕하세Z요Y", "the recalled line");
  });

  test("with the protocol on, PageUp still scrolls the fullscreen viewport", async () => {
    const tui = launch("fullscreen", true, { columns: 80, rows: 14 });
    await enabled(tui);
    await homeShown(tui);
    expect(tui.screen.text()).not.toContain("/ 명령");
    tui.press(PAGE_UP);
    await tui.waitFor((text) => !text.includes(LAST_HOME_ROW), "the first page up");
    tui.press(PAGE_UP);
    await tui.waitFor((text) => text.includes("/ 명령"), "the intro hints at the top");
  });

  test("a terminal that never answers gets no protocol, and the fallbacks still break lines", async () => {
    const tui = launch("regular", false);
    await homeShown(tui);
    tui.press("a");
    await tui.waitFor(() => tui.inputLine() === "> a", "a");
    tui.press("\u001b\r");
    await tui.waitFor(() => tui.live().input.length === 2, "Alt+Enter's line break");
    tui.press("b");
    await tui.waitFor(() => tui.inputLine().endsWith("b"), "b");
    tui.press("\n");
    await tui.waitFor(() => tui.live().input.length === 3, "Ctrl+J's line break");
    tui.press("c\\");
    await tui.waitFor(() => tui.inputLine().endsWith("c\\"), "the backslash");
    tui.press(KEYS.enter);
    await tui.waitFor(() => tui.live().input.length === 4, "backslash Enter's line break");
    tui.press(`d${KEYS.enter}`);
    await tui.waitFor(
      () => tui.live().transcript.some((line) => line.trimEnd() === " d"),
      "the submitted block",
    );
    const transcript = tui.live().transcript.map((line) => line.trimEnd());
    const block = transcript.indexOf(" a");
    expect(transcript.slice(block, block + 4)).toEqual([" a", " b", " c", " d"]);
    tui.press(KEYS.ctrlC);
    expect(await within(tui.exited, "the app to exit")).toBe(0);
    running = undefined;
    const raw = tui.screen.raw();
    expect(raw).toContain(KITTY_QUERY);
    expect(raw).not.toContain(PUSH);
    expect(raw).not.toContain(POP);
  });
});
