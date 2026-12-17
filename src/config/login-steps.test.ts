import { afterEach, describe, expect, test } from "bun:test";
import { decodeRows } from "../auth/qr.test-support.ts";
import type { LoginContext, LoginMethod, ServiceDefinition } from "../core/adapter.ts";
import { runCli } from "../main.ts";
import { CLI_TEXTS } from "./accounts-env.ts";
import { connect } from "./accounts.ts";
import { readConfig } from "./file.ts";
import {
  GOOD_TOKEN,
  harness,
  rejectionOf,
  writeRawConfig,
  type Harness,
} from "./fixtures.test-support.ts";
import type { Prompter } from "./prompt.ts";
import { twoMethods } from "./methods.test-support.ts";
import { cliSteps } from "./steps.ts";
import { DEFAULT_USER_AGENT } from "./user-agent.ts";

let current: Harness | undefined;

async function setup(answers: readonly string[], services: readonly ServiceDefinition[]) {
  current = await harness({ services, answers });
  return current;
}

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const OPTIONS = [
  { id: "T1", label: "Alpha" },
  { id: "T2", label: "Beta" },
  { id: "T3", label: "Gamma" },
];

const emailRun = (run: LoginMethod["run"]) => twoMethods("slack", { email: { run } }).definition;

describe("ask and choose during a login", () => {
  test("ask shows the prompt and returns the typed code; a code is asked as a secret", async () => {
    let code: string | undefined;
    const definition = emailRun(async (ctx) => {
      code = await ctx.ask({ label: "Email code", help: "Sent to a@b.c", secret: true });
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", "", " 123456 "], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(code).toBe(" 123456 ");
    expect(h.prompter.asked[2]).toEqual({ question: "Email code: ", options: { secret: true } });
    expect(h.out).toContain("Sent to a@b.c");
  });

  test("choose numbers the options; a single choice takes a number or a label, Enter takes 1", async () => {
    const picked: (readonly string[])[] = [];
    const definition = emailRun(async (ctx) => {
      for (let i = 0; i < 3; i++)
        picked.push(await ctx.choose({ label: "Workspace", options: OPTIONS }));
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", "", "2", "Gamma", ""], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(picked).toEqual([["T2"], ["T3"], ["T1"]]);
    expect(h.out).toContain("Workspace\n1. Alpha\n2. Beta\n3. Gamma");
    expect(h.prompter.asked[2]?.options).toEqual({
      secret: false,
      choices: ["Alpha", "Beta", "Gamma"],
    });
  });

  test("a multiple choice takes 1,3 or all; a bad answer says the choices and asks again", async () => {
    const picked: (readonly string[])[] = [];
    const definition = emailRun(async (ctx) => {
      for (let i = 0; i < 2; i++) {
        picked.push(await ctx.choose({ label: "Workspaces", options: OPTIONS, multiple: true }));
      }
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", "", "1, 3", "1,9", "all"], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(picked).toEqual([
      ["T1", "T3"],
      ["T1", "T2", "T3"],
    ]);
    expect(h.err).toEqual(["Choose one of: Alpha, Beta, Gamma, all"]);
  });

  test("a single choice takes no list: 1,2 says the choices and asks again, then one id", async () => {
    const picked: (readonly string[])[] = [];
    const definition = emailRun(async (ctx) => {
      picked.push(await ctx.choose({ label: "Workspace", options: OPTIONS }));
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", "", "1,2", "2"], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(h.err).toEqual(["Choose one of: Alpha, Beta, Gamma"]);
    expect(h.prompter.asked.slice(2).map((ask) => ask.question)).toEqual([
      "Workspace: ",
      "Workspace: ",
    ]);
    expect(picked).toEqual([["T2"]]);
  });

  test("aborting the signal while ask or choose waits rejects it with exactly that reason", async () => {
    for (const step of ["ask", "choose"] as const) {
      const reason = new Error(`owner left during ${step}`);
      const controller = new AbortController();
      const answers = ["team-a", ""];
      // The third question is the login's own: it never gets an answer, the owner leaves instead.
      const prompter: Prompter = {
        ask: async () => {
          const answer = answers.shift();
          if (answer !== undefined) return answer;
          queueMicrotask(() => controller.abort(reason));
          return new Promise<string>(() => {});
        },
      };
      const caught: unknown[] = [];
      const definition = emailRun(async (ctx) => {
        try {
          await (step === "ask"
            ? ctx.ask({ label: "Email code", secret: true })
            : ctx.choose({ label: "Workspace", options: OPTIONS }));
        } catch (error) {
          caught.push(error);
        }
        return { token: GOOD_TOKEN };
      });
      const h = await setup([], [definition]);
      const env = { ...h.deps, prompter, signal: controller.signal };
      expect(await rejectionOf(connect(definition, env))).toBe(reason);
      expect(caught).toEqual([reason]);
      expect(h.store.entries().size).toBe(0);
      await h.cleanup();
    }
  });

  test("running out of answers during ask cancels the connect and saves nothing", async () => {
    const definition = emailRun(async (ctx) => {
      await ctx.ask({ label: "Email code", secret: true });
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", ""], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(h.err).toEqual(["termsg: no scripted answer left"]);
    expect(h.store.entries().size).toBe(0);
    expect((await readConfig(h.configDir)).services.size).toBe(0);
  });
});

describe("what a login context holds", () => {
  test("userAgent is a desktop Chrome UA, or config.userAgent as written", async () => {
    const seen: string[] = [];
    const definition = emailRun(async (ctx) => {
      seen.push(ctx.userAgent);
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", "", "team-a", ""], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    await writeRawConfig(h.configDir, { services: {}, userAgent: "Custom/1.0" });
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(seen).toEqual([DEFAULT_USER_AGENT, "Custom/1.0"]);
    expect(DEFAULT_USER_AGENT).toMatch(/^Mozilla\/5\.0 \(Macintosh;.* Chrome\/\d+\.0\.0\.0 Safari/);
    expect((await readConfig(h.configDir)).userAgent).toBe("Custom/1.0");
  });

  test("previous holds the stored fields and secrets, and nothing after a disconnect", async () => {
    const seen: (LoginContext["previous"] | undefined)[] = [];
    const definition = emailRun(async (ctx) => {
      seen.push(ctx.previous);
      return { token: GOOD_TOKEN };
    });
    const h = await setup(["team-a", "", "team-b", "", "team-c", ""], [definition]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(await runCli(["disconnect", "slack"], h.deps)).toBe(0);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(seen).toEqual([undefined, { workspace: "team-a", token: GOOD_TOKEN }, undefined]);
  });
});

describe("a QR shown from the command line", () => {
  const QR = "https://example.com/ra/fake-0123456789";

  test("prints the QR once with its countdown, again only for a new code, never redrawn", () => {
    const out: string[] = [];
    const show = cliSteps(
      CLI_TEXTS,
      (text) => out.push(text),
      () => 100,
      () => 1_000,
    );
    show({ kind: "qr", data: QR, caption: "Scan it", expiresAt: 126_000 });
    show({ kind: "qr", data: QR, caption: "Scan it", expiresAt: 126_000 });
    show({ kind: "qr", data: `${QR}-2`, caption: "Scan it", expiresAt: 61_000 });
    show({ kind: "text", text: "Approve on your phone" });
    expect(out).toHaveLength(3);
    const [first = [], second = []] = out.map((text) => text.split("\n"));
    expect([first[0], first.at(-1)]).toEqual(["Scan it", "Time left 2:05"]);
    expect(decodeRows(first.slice(1, -1))).toBe(QR);
    expect([second[0], second.at(-1)]).toEqual(["Scan it", "Time left 1:00"]);
    expect(out[2]).toBe("Approve on your phone");
  });

  test("a terminal too narrow for the code gets the notice and the data as text", () => {
    const out: string[] = [];
    cliSteps(
      CLI_TEXTS,
      (text) => out.push(text),
      () => 20,
    )({ kind: "qr", data: QR, caption: "Scan it" });
    expect(out).toEqual([["Scan it", CLI_TEXTS.qrTooNarrow, QR].join("\n")]);
  });

  test("Ctrl+C while a QR waits cancels the login through its signal and saves nothing", async () => {
    const listeners = new Set<() => void>();
    let aborted = false;
    const definition = twoMethods("slack", {
      qr: {
        run: (ctx) => {
          ctx.signal.addEventListener("abort", () => (aborted = true));
          ctx.show({ kind: "qr", data: QR, caption: "Scan it" });
          return new Promise(() => {});
        },
      },
    }).definition;
    const h = await setup(["team-a", "QR"], [definition]);
    const deps = {
      ...h.deps,
      onInterrupt: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      show: () => {
        for (const listener of listeners) listener();
      },
    };
    expect(await runCli(["connect", "slack"], deps)).toBe(1);
    expect(h.err).toEqual(["termsg: cancelled"]);
    expect(aborted).toBe(true);
    expect(listeners.size).toBe(0);
    expect(h.store.entries().size).toBe(0);
  });
});
