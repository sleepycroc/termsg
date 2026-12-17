import { fakeTerminal, KEYS } from "./terminal.test-support.ts";
import { describe, expect, test } from "bun:test";
import { Static, Text, useInput } from "ink";
import { createElement, Fragment, useEffect, useState } from "react";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { within } from "./pty.test-support.ts";
import { runTerminal, startTui } from "./start.tsx";
import { demoServices } from "./session.ts";
import type { XtermMirror } from "./xterm-mirror.test-support.ts";

const SIZE = { columns: 80, rows: 24 };
const SHOW_CURSOR = "\u001b[?25h";
const HIDE_CURSOR = "\u001b[?25l";

type Terminal = ReturnType<typeof fakeTerminal>;

const homeShown = (term: Terminal) =>
  term.screen.waitFor(
    (text) => text.includes("12. [메일] GitHub") && text.includes("안 읽음"),
    "the home timeline above the editor",
  );

function expectTranscriptOnly(screen: XtermMirror, lastLine: string) {
  const lines = screen.content();
  expect(lines.at(-1)?.trimEnd()).toBe(lastLine);
  expect(lines.filter((line) => line.includes("─") || line.includes("안 읽음"))).toEqual([]);
}

function expectRestored(term: Terminal) {
  const raw = term.screen.raw();
  expect(raw.lastIndexOf(SHOW_CURSOR)).toBeGreaterThan(raw.lastIndexOf(HIDE_CURSOR));
  expect(term.rawModes).toContain(true);
  expect(term.rawModes.at(-1)).toBe(false);
}

describe("leaving the main screen", () => {
  test("/종료 erases the live region, restores the cursor and cooked mode, and exits 0", async () => {
    const term = fakeTerminal(SIZE);
    const exited = startTui(demoServices(createDemoAdapters()), term.streams);
    await homeShown(term);
    term.press(`/종료${KEYS.enter}`);
    expect(await within(exited, "the app to exit")).toBe(0);
    await term.screen.idle();
    expectTranscriptOnly(term.screen, " /종료");
    expectRestored(term);
  });

  test("Ctrl+C leaves the transcript ending with the home timeline", async () => {
    const term = fakeTerminal(SIZE);
    const exited = startTui(demoServices(createDemoAdapters()), term.streams);
    await homeShown(term);
    term.press(KEYS.ctrlC);
    expect(await within(exited, "the app to exit")).toBe(0);
    await term.screen.idle();
    expectTranscriptOnly(term.screen, "12. [메일] GitHub · Your pull request was merged");
    expectRestored(term);
  });

  test("a component throwing while rendering erases the live region and rejects", async () => {
    const term = fakeTerminal(SIZE);
    function Boom() {
      const [broken, setBroken] = useState(false);
      useInput(() => {});
      useEffect(() => setBroken(true), []);
      if (broken) throw new Error("render failed");
      return createElement(
        Fragment,
        null,
        createElement(Static<string>, {
          items: ["TRANSCRIPT"],
          children: (item: string) => createElement(Text, { key: item }, item),
        }),
        createElement(Text, null, "LIVE REGION"),
      );
    }
    const exited = runTerminal(createElement(Boom), "regular", term.streams);
    expect(
      await within(
        exited.then(() => "resolved", String),
        "the failed render",
      ),
    ).toBe("Error: render failed");
    await term.screen.idle();
    expect(term.screen.content()).toEqual(["TRANSCRIPT"]);
    expectRestored(term);
  });

  test("an unhandled rejection erases the live region and rejects with it", async () => {
    const term = fakeTerminal(SIZE);
    const exited = startTui(demoServices(createDemoAdapters()), term.streams);
    await homeShown(term);
    process.emit("unhandledRejection", new Error("late close"), Promise.resolve());
    expect(
      await within(
        exited.then(() => "resolved", String),
        "the app to fail",
      ),
    ).toBe("Error: late close");
    await term.screen.idle();
    expectTranscriptOnly(term.screen, "12. [메일] GitHub · Your pull request was merged");
    expectRestored(term);
  });
});
