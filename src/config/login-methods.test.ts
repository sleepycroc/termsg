import { afterEach, describe, expect, test } from "bun:test";
import type { ServiceDefinition } from "../core/adapter.ts";
import { runCli } from "../main.ts";
import { CLI_TEXTS } from "./accounts-env.ts";
import { readConfig } from "./file.ts";
import { GOOD_TOKEN, harness, loginMethod, type Harness } from "./fixtures.test-support.ts";
import { GOOD_SESSION, twoMethods } from "./methods.test-support.ts";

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
const METHODS = "Login method: 1. 이메일 코드, 2. QR, 3. manual (Enter: 이메일 코드)";
const NOTICE_TEXT = "QR logins use an unofficial API.";

describe("a service with two login methods", () => {
  test("offers both labels and manual; Enter runs the first, which asks none of its fields", async () => {
    const { definition, runs } = twoMethods("discord");
    const h = await setup(["team-a", ""], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(h.out).toContain(METHODS);
    expect(h.prompter.asked[1]?.options.choices).toEqual(["이메일 코드", "QR", "manual"]);
    expect(questions(h)).toEqual(["Workspace: ", CLI_TEXTS.loginQuestion]);
    expect(runs.map((run) => run.method)).toEqual(["email"]);
    expect([...h.store.entries()]).toEqual([["discord:token", GOOD_TOKEN]]);
  });

  test("the second method, by label or number, fills its own field and skips the other's", async () => {
    for (const answer of ["QR", "2", "qr"]) {
      const { definition, runs } = twoMethods("discord");
      const h = await setup(["team-a", answer], [definition]);
      expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
      expect(questions(h)).toEqual(["Workspace: ", CLI_TEXTS.loginQuestion]);
      expect(runs.map((run) => run.method)).toEqual(["qr"]);
      expect([...h.store.entries()]).toEqual([["discord:session", GOOD_SESSION]]);
      await h.cleanup();
    }
  });

  test("manual asks every visible field, and a bad answer asks the method again", async () => {
    const { definition, runs } = twoMethods("discord");
    const h = await setup(["team-a", "4", "manual", GOOD_TOKEN, "sess", "b"], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(questions(h)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      CLI_TEXTS.loginQuestion,
      "Token: ",
      "Session: ",
      "Mode [a/b] (optional): ",
    ]);
    expect(h.err).toContain("Choose one of: 이메일 코드, QR, manual");
    expect(runs).toEqual([]);
  });

  test("only the available methods are offered", async () => {
    const { definition, runs } = twoMethods("discord", { email: { available: () => false } });
    const h = await setup(["team-a", ""], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(h.prompter.asked[1]?.options.choices).toEqual(["QR", "manual"]);
    expect(runs.map((run) => run.method)).toEqual(["qr"]);
  });
});

describe("where the method question comes", () => {
  const fillsSecret = () =>
    loginMethod({
      fills: ["secret"],
      provider: () => undefined,
      run: async () => ({ secret: "x" }),
    });

  test("before the first visible field when every covered field is hidden", async () => {
    const base = twoMethods("discord").definition;
    const hidden = {
      key: "secret",
      label: "Secret",
      secret: true,
      help: "",
      hidden: true,
    } as const;
    const definition: ServiceDefinition = {
      ...base,
      credentials: [...base.credentials, hidden],
      logins: [fillsSecret()],
      verify: async () => ({ account: "ok" }),
    };
    const h = await setup(["", "team-a", "t", "s", ""], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(questions(h)).toEqual([
      CLI_TEXTS.loginQuestion,
      "Workspace: ",
      "Token: ",
      "Session: ",
      "Mode [a/b] (optional): ",
    ]);
  });

  test("before verify when the service has no visible field", async () => {
    const definition: ServiceDefinition = {
      ...twoMethods("discord").definition,
      credentials: [{ key: "secret", label: "Secret", secret: true, help: "", hidden: true }],
      logins: [fillsSecret()],
      verify: async ({ credentials }) => ({ account: credentials["secret"] ?? "none" }),
    };
    const h = await setup([""], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(questions(h)).toEqual([CLI_TEXTS.loginQuestion]);
    expect(h.out).toContain("Connected 디코 (discord) as x");
  });
});

describe("a method's notice", () => {
  const withNotice = () => twoMethods("discord", { qr: { notice: () => NOTICE_TEXT } }).definition;

  test("shows once before run; anything but yes goes back to the method question", async () => {
    const { definition, runs } = twoMethods("discord", { qr: { notice: () => NOTICE_TEXT } });
    const h = await setup(["team-a", "QR", "no", "QR", "yes"], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(questions(h)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      CLI_TEXTS.confirmQuestion,
      CLI_TEXTS.loginQuestion,
      CLI_TEXTS.confirmQuestion,
    ]);
    expect(h.out.filter((line) => line === NOTICE_TEXT)).toHaveLength(2);
    expect(h.out.filter((line) => line === METHODS)).toHaveLength(2);
    expect(runs.map((run) => run.method)).toEqual(["qr"]);
  });

  test("once confirmed, the definition's save-time notice is not asked again", async () => {
    const definition = { ...withNotice(), notice: () => "Saving needs a yes." };
    const h = await setup(["team-a", "QR", "yes"], [definition]);
    expect(await runCli(["connect", "discord"], h.deps)).toBe(0);
    expect(h.out).not.toContain("Saving needs a yes.");

    const email = await setup(["team-a", "", "yes"], [definition]);
    expect(await runCli(["connect", "discord"], email.deps)).toBe(0);
    expect(email.out).toContain("Saving needs a yes.");
    expect((await readConfig(email.configDir)).services.get("discord")?.account).toBe("team-a-bot");
  });
});
