import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { configPath, readConfig } from "./config/file.ts";
import { fakeService, GOOD_TOKEN, harness, type Harness } from "./config/fixtures.test-support.ts";
import { runCli } from "./main.ts";

let current: Harness | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

async function setup(config?: object) {
  current = await harness({ services: [fakeService("slack")], answers: ["team", GOOD_TOKEN, ""] });
  if (config !== undefined) {
    await mkdir(current.configDir, { recursive: true });
    await writeFile(configPath(current.configDir), JSON.stringify(config));
  }
  return current;
}

const modesOf = (h: Harness) => h.startOptions.map((options) => options.mode);

describe("choosing the TUI mode", () => {
  test("is regular by default", async () => {
    const h = await setup();
    expect(await runCli(["--demo"], h.deps)).toBe(0);
    expect(h.startOptions).toEqual([{ mode: "regular" }]);
    expect(h.err).toEqual([]);
  });

  test.each([
    [["--demo", "--tui-mode", "fullscreen"]],
    [["--tui-mode", "fullscreen", "--demo"]],
    [["--demo", "--tui-mode=fullscreen"]],
  ])("--tui-mode selects fullscreen: %j", async (argv) => {
    const h = await setup();
    expect(await runCli(argv, h.deps)).toBe(0);
    expect(modesOf(h)).toEqual(["fullscreen"]);
  });

  test("the config's tuiMode selects fullscreen, and the flag overrides it", async () => {
    const h = await setup({ services: {}, tuiMode: "fullscreen" });
    expect(await runCli(["--demo"], h.deps)).toBe(0);
    expect(await runCli(["--demo", "--tui-mode", "regular"], h.deps)).toBe(0);
    expect(modesOf(h)).toEqual(["fullscreen", "regular"]);
  });

  test("the connected services start in the config's mode too", async () => {
    const h = await setup({ services: {}, tuiMode: "fullscreen" });
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect((await readConfig(h.configDir)).tuiMode).toBe("fullscreen");
    expect(await runCli([], h.deps)).toBe(0);
    expect(modesOf(h)).toEqual(["fullscreen"]);
  });

  test.each([
    [["--tui-mode", "wide"], "got wide"],
    [["--demo", "--tui-mode"], "got no value"],
    [["--tui-mode=", "--demo"], "got no value"],
  ])("an invalid --tui-mode prints usage and exits 2: %j", async (argv, problem) => {
    const h = await setup();
    expect(await runCli(argv, h.deps)).toBe(2);
    expect(h.err[0]).toBe(`termsg: --tui-mode takes regular or fullscreen; ${problem}`);
    expect(h.err[1]).toContain("Usage:");
    expect(h.startOptions).toEqual([]);
  });

  test("--tui-mode with a command that starts no TUI is an unknown argument", async () => {
    const h = await setup();
    expect(await runCli(["status", "--tui-mode", "fullscreen"], h.deps)).toBe(1);
    expect(h.err[0]).toBe("termsg: unknown arguments: status --tui-mode fullscreen");
  });

  test("the config's chatPageSize reaches the TUI as written, and connecting keeps it", async () => {
    const h = await setup({ services: {}, chatPageSize: "many" });
    expect(await runCli(["--demo"], h.deps)).toBe(0);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect((await readConfig(h.configDir)).chatPageSize).toBe("many");
    expect(await runCli([], h.deps)).toBe(0);
    expect(h.startOptions).toEqual([
      { mode: "regular", chatPageSize: "many" },
      { mode: "regular", chatPageSize: "many" },
    ]);
    expect(h.err).toEqual([]);
  });

  test("an invalid tuiMode in the config falls back to regular with one notice", async () => {
    const h = await setup({ services: {}, tuiMode: "wide" });
    expect(await runCli(["--demo"], h.deps)).toBe(0);
    expect(modesOf(h)).toEqual(["regular"]);
    expect(h.err).toEqual([
      'termsg: tuiMode in the config must be "regular" or "fullscreen", not "wide"; using regular',
    ]);
  });
});
