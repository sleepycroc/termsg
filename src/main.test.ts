import { afterEach, describe, expect, test } from "bun:test";
import { writeFile, mkdir } from "node:fs/promises";
import pkg from "../package.json" with { type: "json" };
import { configPath } from "./config/file.ts";
import { fakeService, GOOD_TOKEN, harness, type Harness } from "./config/fixtures.test-support.ts";
import { SERVICE_IDS } from "./core/types.ts";
import { runCli } from "./main.ts";
import { KEYS, runTui } from "./tui/terminal.test-support.ts";

let current: Harness | undefined;
let tui: ReturnType<typeof runTui> | undefined;

afterEach(async () => {
  tui?.press(KEYS.ctrlC);
  await tui?.exited;
  tui = undefined;
  await current?.cleanup();
  current = undefined;
});

async function setup(services = [fakeService("slack")], answers: readonly string[] = []) {
  current = await harness({ services, answers });
  return current;
}

describe("runCli", () => {
  test("--version prints the package version", async () => {
    const h = await setup();
    expect(await runCli(["--version"], h.deps)).toBe(0);
    expect({ out: h.out, err: h.err }).toEqual({ out: [pkg.version], err: [] });
  });

  test("--help prints usage with every subcommand", async () => {
    const h = await setup();
    expect(await runCli(["--help"], h.deps)).toBe(0);
    for (const command of [
      "termsg connect <service>",
      "termsg disconnect",
      "termsg status",
      "termsg --demo",
    ]) {
      expect(h.out.join("\n")).toContain(command);
    }
  });

  test("--demo starts the TUI with a demo adapter for every service", async () => {
    const h = await setup();
    expect(await runCli(["--demo"], h.deps)).toBe(0);
    const [services] = h.started;
    expect([...(services?.loaded.adapters.keys() ?? [])].toSorted()).toEqual(
      SERVICE_IDS.toSorted(),
    );
    expect(services?.config).toBeUndefined();
  });

  test("--demo exits with the status the TUI reports, e.g. after SIGTERM", async () => {
    const h = await harness({ services: [fakeService("slack")], startTui: async () => 143 });
    current = h;
    expect(await runCli(["--demo"], h.deps)).toBe(143);
  });

  test("with nothing connected, starts the TUI with a notice saying how to connect", async () => {
    const h = await setup([fakeService("slack"), fakeService("kakao")]);
    const started = Promise.withResolvers<ReturnType<typeof runTui>>();
    const exitCode = runCli([], {
      ...h.deps,
      startTui: (services) => {
        const running = runTui(services);
        started.resolve(running);
        return running.exited;
      },
    });
    tui = await started.promise;
    const screen = await tui.waitFor(
      (f) => f.includes("대화가 없어요."),
      "the empty home under the notice",
    );
    expect(screen).toContain("연결된 서비스가 없어요. /연결 로 연결하세요");
    expect(h.out).toEqual([]);
    tui.submit("/종료");
    expect(await exitCode).toBe(0);
    tui = undefined;
  });

  test("a malformed config file is reported, not thrown", async () => {
    const h = await setup();
    await mkdir(h.configDir, { recursive: true });
    await writeFile(configPath(h.configDir), "{");
    expect(await runCli(["status"], h.deps)).toBe(1);
    expect(h.err.join("\n")).toContain("the config file is not valid JSON");
  });

  test("unknown arguments fail with usage on stderr", async () => {
    const h = await setup();
    expect(await runCli(["connect"], h.deps)).toBe(1);
    expect(h.err.join("\n")).toContain("unknown arguments: connect");
  });
});

describe("termsg with connected services", () => {
  test("starts the TUI; one service lists its chats while a throwing one shows an error line", async () => {
    const broken = fakeService("discord", {
      create: () => {
        throw new Error("adapter exploded");
      },
    });
    const h = await setup(
      [fakeService("slack"), broken],
      ["team-a", GOOD_TOKEN, "", "team-b", GOOD_TOKEN, ""],
    );
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);

    const started = Promise.withResolvers<ReturnType<typeof runTui>>();
    const deps = {
      ...h.deps,
      startTui: (services: Parameters<typeof runTui>[0]) => {
        const running = runTui(services);
        started.resolve(running);
        return running.exited;
      },
    };
    const exitCode = runCli([], deps);
    tui = await started.promise;

    const home = await tui.waitFor(
      (f) => f.includes("[디코] unavailable"),
      "the discord error line",
    );
    expect(home).toContain("[디코] unavailable: could not start: adapter exploded");
    expect(home).toContain("[슬랙] #general");

    tui.submit("/슬랙");
    const list = await tui.waitFor(
      (f) => f.includes("2. #dev · 배포 끝났어요"),
      "the slack chat list",
    );
    expect(list).toContain("\n1. #general (3) · 확인했습니다");

    tui.submit("/종료");
    expect(await exitCode).toBe(0);
    tui = undefined;
  });
});
