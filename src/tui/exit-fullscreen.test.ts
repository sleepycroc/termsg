import { fakeTerminal, KEYS } from "./terminal.test-support.ts";
import { describe, expect, test } from "bun:test";
import { Text, useInput } from "ink";
import { createElement, useEffect, useState } from "react";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { ptyChild, PTY_TEST_TIMEOUT_MS, within, type ChildMode } from "./pty.test-support.ts";
import { runTerminal, startTui } from "./start.tsx";
import { demoServices } from "./session.ts";

const SIZE = { columns: 80, rows: 24 };
const ENTER_ALT = "\u001b[?1049h";
const LEAVE_ALT = "\u001b[?1049l";
const SHOW_CURSOR = "\u001b[?25h";
const LAST_HOME_ROW = "12. [메일] GitHub · Your pull request was merged";

const homeShown = (text: string) => text.includes(LAST_HOME_ROW) && text.includes("안 읽음");

function expectLeftAlternateScreen(raw: string) {
  expect(raw.indexOf(ENTER_ALT)).toBeGreaterThanOrEqual(0);
  expect(raw.lastIndexOf(LEAVE_ALT)).toBeGreaterThan(raw.indexOf(ENTER_ALT));
  expect(raw.lastIndexOf(SHOW_CURSOR)).toBeGreaterThan(raw.lastIndexOf(LEAVE_ALT));
}

function started() {
  const term = fakeTerminal(SIZE);
  term.streams.stdout?.write("BEFORE\n");
  return term;
}

function expectRestored(term: ReturnType<typeof fakeTerminal>) {
  expectLeftAlternateScreen(term.screen.raw());
  expect(term.screen.content()).toEqual(["BEFORE"]);
  expect(term.rawModes).toContain(true);
  expect(term.rawModes.at(-1)).toBe(false);
}

describe("leaving the alternate screen", () => {
  for (const [name, keys] of [
    ["/종료", `/종료${KEYS.enter}`],
    ["Ctrl+C", KEYS.ctrlC],
  ] as const) {
    test(`${name} brings back the screen from before, the cursor and cooked mode`, async () => {
      const term = started();
      const exited = startTui(demoServices(createDemoAdapters()), term.streams, {
        mode: "fullscreen",
      });
      await term.screen.waitFor(homeShown, "the home timeline above the editor");
      term.press(keys);
      expect(await within(exited, "the app to exit")).toBe(0);
      await term.screen.idle();
      expectRestored(term);
    });
  }

  test("a component throwing while rendering restores the terminal and rejects", async () => {
    const term = started();
    function Boom() {
      const [broken, setBroken] = useState(false);
      useInput(() => {});
      useEffect(() => setBroken(true), []);
      if (broken) throw new Error("render failed");
      return createElement(Text, null, "FULL SCREEN");
    }
    const exited = runTerminal(createElement(Boom), "fullscreen", term.streams);
    const outcome = await within(
      exited.then(() => "resolved", String),
      "the failed render",
    );
    expect(outcome).toBe("Error: render failed");
    await term.screen.idle();
    expectRestored(term);
  });

  test("an unhandled rejection restores the terminal and rejects with it", async () => {
    const term = started();
    const exited = startTui(demoServices(createDemoAdapters()), term.streams, {
      mode: "fullscreen",
    });
    await term.screen.waitFor(homeShown, "the home timeline above the editor");
    process.emit("unhandledRejection", new Error("late close"), Promise.resolve());
    const outcome = await within(
      exited.then(() => "resolved", String),
      "the app to fail",
    );
    expect(outcome).toBe("Error: late close");
    await term.screen.idle();
    expectRestored(term);
  });
});

function fullscreenChild(mode: ChildMode) {
  const child = ptyChild(mode, SIZE, "fullscreen");
  const ready = () => child.screen.waitFor(homeShown, "the home timeline above the editor");
  return { child, ready };
}

describe("leaving the alternate screen in a real terminal", () => {
  for (const [signal, status] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    test(
      `${signal} brings back the shell screen, then exits with ${status}`,
      async () => {
        const { child, ready } = fullscreenChild("run");
        await ready();
        child.proc.kill(signal);
        expect(await child.exited()).toBe(status);
        expectLeftAlternateScreen(child.screen.raw());
        expect(child.screen.content()).toEqual(["BEFORE", "RESTORED raw=false"]);
      },
      PTY_TEST_TIMEOUT_MS,
    );
  }

  for (const [name, keys] of [
    ["/종료", `/종료${KEYS.enter}`],
    ["Ctrl+C", KEYS.ctrlC],
  ] as const) {
    test(
      `${name} brings back the shell screen, then exits with 0`,
      async () => {
        const { child, ready } = fullscreenChild("run");
        await ready();
        child.type(keys);
        expect(await child.exited()).toBe(0);
        expect(child.screen.content()).toEqual(["BEFORE", "RESTORED raw=false"]);
      },
      PTY_TEST_TIMEOUT_MS,
    );
  }

  test(
    "SIGTERM still exits with 143 when an adapter's close never settles",
    async () => {
      const { child, ready } = fullscreenChild("hang");
      await ready();
      child.proc.kill("SIGTERM");
      expect(await child.exited()).toBe(143);
      expect(child.screen.content()).toEqual(["BEFORE", "RESTORED raw=false"]);
    },
    PTY_TEST_TIMEOUT_MS,
  );

  test(
    "an unhandled rejection brings back the shell screen and surfaces the error",
    async () => {
      const { child } = fullscreenChild("reject");
      const failed = "FAILED Error: late close raw=false";
      await child.screen.waitFor((text) => text.includes(failed), "the failure line");
      child.kill();
      await child.exited();
      expectLeftAlternateScreen(child.screen.raw());
      expect(child.screen.content()).toEqual(["BEFORE", failed]);
    },
    PTY_TEST_TIMEOUT_MS,
  );
});
