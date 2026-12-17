import { afterEach, describe, expect, test } from "bun:test";
import type { ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { onSigint, runCli } from "../main.ts";
import { CLI_TEXTS } from "./accounts-env.ts";
import { readConfig } from "./file.ts";
import {
  GOOD_TOKEN,
  harness,
  loginService,
  writeRawConfig,
  type Harness,
} from "./fixtures.test-support.ts";

let current: Harness | undefined;

async function setup(answers: readonly string[], services: readonly ServiceDefinition[]) {
  current = await harness({ services, answers });
  return current;
}

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const questions = (h: Harness) => h.prompter.asked.map((ask) => ask.question);

/** A hidden `refresh` first; the login fills it and `token`, and makes `mode` unnecessary. */
function withSkips(): ServiceDefinition {
  const base = loginService("slack", {
    fills: ["refresh", "token"],
    skips: ["mode"],
    run: async () => ({ refresh: "refresh-1", token: GOOD_TOKEN }),
  });
  const refresh = {
    key: "refresh",
    label: "Refresh",
    secret: true,
    help: "",
    hidden: true,
  } as const;
  return { ...base, credentials: [refresh, ...base.credentials] };
}

describe("fills and skips", () => {
  test("the method comes right before the first visible field of fills ∪ skips", async () => {
    const h = await setup(["team-a", "manual", GOOD_TOKEN, "b"], [withSkips()]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(questions(h)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      "Token: ",
      "Mode [a/b] (optional): ",
    ]);
  });

  test("after a browser login a skipped field is not asked, and hidden fills are saved", async () => {
    const h = await setup(["team-a", "", "client-1"], [withSkips()]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(questions(h)).toEqual(["Workspace: ", CLI_TEXTS.loginQuestion, "Slack app Client ID: "]);
    expect([...h.store.entries()]).toEqual([
      ["slack:refresh", "refresh-1"],
      ["slack:token", GOOD_TOKEN],
    ]);
    expect((await readConfig(h.configDir)).services.get("slack")?.fields).toEqual({
      workspace: "team-a",
    });
  });
});

describe("what a login sees and shows", () => {
  test("browserPath reaches run from the config", async () => {
    let seen: unknown;
    const slack = loginService("slack", {
      run: async (ctx) => {
        seen = ctx.browserPath;
        return { token: GOOD_TOKEN };
      },
    });
    const h = await setup(["team-a", "", ""], [slack]);
    await writeRawConfig(h.configDir, {
      services: {},
      oauth: { slack: { clientId: "configured" } },
      browserPath: "/Applications/Browser.app",
    });
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(seen).toBe("/Applications/Browser.app");
  });

  test("waiting() without a URL shows the waiting text and no address line", async () => {
    const slack = loginService("slack", {
      run: async (ctx) => {
        ctx.waiting();
        return { token: GOOD_TOKEN };
      },
    });
    const h = await setup(["team-a", "", "client-1", ""], [slack]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(h.out).toContain(CLI_TEXTS.loginWaiting);
    expect(h.out.join("\n")).not.toContain(CLI_TEXTS.loginUrlHint);
    expect(h.out.join("\n")).not.toContain("undefined");
  });

  test("Microsoft asks no Client Secret", async () => {
    const mail = loginService("mail", { provider: () => "microsoft" });
    const h = await setup(["team-a", "", "ms-client", ""], [mail]);
    expect(await runCli(["connect", "mail"], h.deps)).toBe(0);
    expect(questions(h)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      "Microsoft app Client ID: ",
      "Mode [a/b] (optional): ",
    ]);
  });
});

describe("termsg connect while the login runs", () => {
  test("says Ctrl+C cancels, and holds a SIGINT handler only until run settles", async () => {
    const baseline = process.listenerCount("SIGINT");
    const during: { listeners: number; shown: boolean }[] = [];
    let fail = false;
    const slack = loginService("slack", {
      run: async () => {
        during.push({
          listeners: process.listenerCount("SIGINT"),
          shown: current?.out.includes(CLI_TEXTS.loginWorking) ?? false,
        });
        if (fail) throw new AdapterError("auth", "denied");
        return { token: GOOD_TOKEN };
      },
    });
    const h = await setup(["team-a", "", "client-1", "", "team-a", ""], [slack]);
    const deps = { ...h.deps, onInterrupt: onSigint };
    expect(await runCli(["connect", "slack"], deps)).toBe(0);
    expect(process.listenerCount("SIGINT")).toBe(baseline);
    fail = true;
    expect(await runCli(["connect", "slack"], deps)).toBe(1);
    expect(process.listenerCount("SIGINT")).toBe(baseline);
    expect(during).toEqual([
      { listeners: baseline + 1, shown: true },
      { listeners: baseline + 1, shown: true },
    ]);
  });
});
