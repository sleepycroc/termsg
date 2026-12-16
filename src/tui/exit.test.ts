import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { Writable } from "node:stream";
import { useInput } from "ink";
import { createElement, useEffect, useState } from "react";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { runFullScreen, startTui, type TuiStreams } from "./start.tsx";
import { fakeStdin, KEYS } from "./terminal.test-support.ts";

/** Each wait fails with its own message well before the per-test timeout of the PTY tests. */
const WAIT_MS = 5_000;
const PTY_TEST_TIMEOUT_MS = 20_000;
const ENTER_ALT = "\u001b[?1049h";
const LEAVE_ALT = "\u001b[?1049l";
const SHOW_CURSOR = "\u001b[?25h";

function within<T>(pending: Promise<T>, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), WAIT_MS);
    pending.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** A fake interactive terminal that keeps the raw bytes Ink writes, escapes included. */
function rawTerminal() {
  const written = new EventEmitter();
  let raw = "";
  const stdout = Object.assign(
    new Writable({
      write(chunk: Buffer | string, _encoding, done) {
        raw += String(chunk);
        written.emit("data");
        done();
      },
    }),
    { columns: 80, rows: 24, isTTY: true },
  );
  const stderr = new Writable({ write: (_chunk, _encoding, done) => done() });
  const { stdin, rawModes } = fakeStdin();
  const streams: TuiStreams = { stdin, stdout, stderr, interactive: true };
  const shows = (text: string) =>
    within(
      new Promise<void>((resolve) => {
        const check = () => {
          if (!raw.includes(text)) return;
          written.off("data", check);
          resolve();
        };
        written.on("data", check);
        check();
      }),
      `output containing ${JSON.stringify(text)}`,
    );
  return { streams, stdin, rawModes, shows, output: () => raw };
}

function expectRestored(output: string, rawModes: readonly boolean[]) {
  expect(output.indexOf(ENTER_ALT)).toBeGreaterThanOrEqual(0);
  expect(output.lastIndexOf(LEAVE_ALT)).toBeGreaterThan(output.indexOf(ENTER_ALT));
  expect(output.lastIndexOf(SHOW_CURSOR)).toBeGreaterThan(output.lastIndexOf(LEAVE_ALT));
  expect(rawModes).toContain(true);
  expect(rawModes.at(-1)).toBe(false);
}

describe("leaving the alternate screen", () => {
  test("/종료 restores the primary screen, the cursor and cooked mode", async () => {
    const term = rawTerminal();
    const exited = startTui(createDemoAdapters(), term.streams);
    await term.shows("전체 대화");
    term.stdin.write(`/종료${KEYS.enter}`);
    expect(await within(exited, "the app to exit")).toBe(0);
    expectRestored(term.output(), term.rawModes);
  });

  test("a component throwing while rendering restores the terminal and rejects", async () => {
    const term = rawTerminal();
    function Boom() {
      const [broken, setBroken] = useState(false);
      useInput(() => {});
      useEffect(() => setBroken(true), []);
      if (broken) throw new Error("render failed");
      return null;
    }
    const exited = runFullScreen(createElement(Boom), term.streams);
    expect(
      await within(
        exited.then(() => "resolved", String),
        "the failed render",
      ),
    ).toBe("Error: render failed");
    expectRestored(term.output(), term.rawModes);
  });
});

/**
 * Runs the demo TUI in a real PTY, so Ink uses the alternate screen as it does for users.
 * `CI` is set on purpose: a terminal is interactive whatever the CI variables say.
 */
async function inPty(mode: "signal" | "reject" | "hang", signal?: NodeJS.Signals) {
  let output = "";
  const decoder = new TextDecoder();
  const started = Promise.withResolvers<void>();
  const proc = Bun.spawn(["bun", join(import.meta.dir, "exit-child.test-support.ts"), mode], {
    env: { ...process.env, TERM: "xterm-256color", CI: "true" },
    terminal: {
      cols: 80,
      rows: 24,
      data: (_terminal, data) => {
        output += decoder.decode(data, { stream: true });
        if (output.includes("전체 대화")) started.resolve();
      },
    },
  });
  try {
    await within(started.promise, "the first frame");
    if (signal !== undefined) proc.kill(signal);
    const code = await within(proc.exited, "the process to exit");
    return { output, code };
  } finally {
    proc.terminal?.close();
  }
}

describe("leaving the alternate screen in a real terminal", () => {
  for (const [signal, status] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const) {
    test(
      `${signal} restores the screen, then the process exits with ${status}`,
      async () => {
        const { output, code } = await inPty("signal", signal);
        expect(output).toContain(ENTER_ALT);
        expect(output.indexOf(LEAVE_ALT)).toBeGreaterThan(output.indexOf(ENTER_ALT));
        expect(output.indexOf("RESTORED raw=false")).toBeGreaterThan(output.indexOf(LEAVE_ALT));
        expect(code).toBe(status);
      },
      PTY_TEST_TIMEOUT_MS,
    );
  }

  test(
    "SIGTERM still exits with 143 when an adapter's close never settles",
    async () => {
      const { output, code } = await inPty("hang", "SIGTERM");
      expect(output.indexOf("RESTORED raw=false")).toBeGreaterThan(output.indexOf(LEAVE_ALT));
      expect(code).toBe(143);
    },
    PTY_TEST_TIMEOUT_MS,
  );

  test(
    "an unhandled rejection restores the screen and surfaces the error",
    async () => {
      const { output } = await inPty("reject");
      expect(output.indexOf(LEAVE_ALT)).toBeGreaterThan(output.indexOf(ENTER_ALT));
      expect(output).toContain("FAILED Error: late close raw=false");
    },
    PTY_TEST_TIMEOUT_MS,
  );
});
