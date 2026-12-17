import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, stat } from "node:fs/promises";
import type { VerifyContext } from "../core/adapter.ts";
import { runCli } from "../main.ts";
import { CLI_TEXTS } from "./accounts-env.ts";
import { connect } from "./accounts.ts";
import { configPath, readConfig, stateDirOf } from "./file.ts";
import {
  fakeService,
  GOOD_TOKEN,
  harness,
  rejectionOf,
  type Harness,
} from "./fixtures.test-support.ts";

const slack = fakeService("slack");
let current: Harness | undefined;

async function setup(answers: readonly string[], services = [slack]) {
  current = await harness({ services, answers });
  return current;
}

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const mode = async (path: string) => (await stat(path)).mode & 0o777;

describe("termsg connect", () => {
  test("stores secrets only in the store and non-secrets only in the 0600 config file", async () => {
    const h = await setup(["team-a", GOOD_TOKEN, "b"]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);

    expect([...h.store.entries()]).toEqual([["slack:token", GOOD_TOKEN]]);
    const file = await readFile(configPath(h.configDir), "utf8");
    expect(file).not.toContain(GOOD_TOKEN);
    expect(JSON.parse(file)).toEqual({
      services: { slack: { account: "team-a-bot", fields: { workspace: "team-a", mode: "b" } } },
    });
    expect(await mode(configPath(h.configDir))).toBe(0o600);
    expect(await mode(h.configDir)).toBe(0o700);
    expect(h.out).toContain("Connected 슬랙 (slack) as team-a-bot");
  });

  test("asks secret fields hidden and the others visible, and accepts a command word", async () => {
    const h = await setup(["team-a", GOOD_TOKEN, ""]);
    expect(await runCli(["connect", "슬랙"], h.deps)).toBe(0);
    expect(h.prompter.asked).toEqual([
      { question: "Workspace: ", options: { secret: false } },
      { question: "Token: ", options: { secret: true } },
      { question: "Mode [a/b] (optional): ", options: { secret: false, choices: ["a", "b"] } },
    ]);
    expect((await readConfig(h.configDir)).services.get("slack")?.fields).toEqual({
      workspace: "team-a",
    });
  });

  test("re-asks until an answer is one of the choices and a required field is filled", async () => {
    const h = await setup(["", "team-a", GOOD_TOKEN, "c", "a"]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(h.err).toEqual(["Workspace is required.", "Choose one of: a, b"]);
    expect((await readConfig(h.configDir)).services.get("slack")?.fields["mode"]).toBe("a");
  });

  test("a failed verify stores nothing", async () => {
    const h = await setup(["team-a", "wrong-token", ""]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(h.err.join("\n")).toContain("could not connect 슬랙 (slack): auth: token rejected");
    expect(h.store.entries().size).toBe(0);
    expect((await readConfig(h.configDir)).services.size).toBe(0);
  });

  test("a notice must be confirmed by typing yes before anything is saved", async () => {
    const risky = fakeService("kakao", { notice: (c) => `Risky for ${c["workspace"]}` });
    const refused = await setup(["team-a", GOOD_TOKEN, "", "y"], [risky]);
    expect(await runCli(["connect", "kakao"], refused.deps)).toBe(1);
    expect(refused.out).toContain("Risky for team-a");
    expect(refused.store.entries().size).toBe(0);
    expect((await readConfig(refused.configDir)).services.size).toBe(0);
    await refused.cleanup();

    const accepted = await setup(["team-a", GOOD_TOKEN, "", "yes"], [risky]);
    expect(await runCli(["connect", "kakao"], accepted.deps)).toBe(0);
    expect([...accepted.store.entries().keys()]).toEqual(["kakao:token"]);
  });

  test("input ending mid-prompt saves nothing", async () => {
    const h = await setup(["team-a"]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(h.err).toEqual(["termsg: no scripted answer left"]);
    expect(h.store.entries().size).toBe(0);
  });

  test("an unknown service lists the available ones", async () => {
    const h = await setup([]);
    expect(await runCli(["connect", "myspace"], h.deps)).toBe(1);
    expect(h.err).toEqual(["termsg: unknown service: myspace", "Services: slack (슬랙)"]);
  });
});

const exists = (path: string) =>
  stat(path).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
      throw error;
    },
  );

describe("connect driven by another front end", () => {
  test("uses the injected messages and accepts only the injected confirm words", async () => {
    const risky = fakeService("kakao", { notice: () => "위험해요" });
    const h = await setup(["team-a", GOOD_TOKEN, "", "예"], [risky]);
    const texts = {
      ...CLI_TEXTS,
      name: () => "카톡",
      confirmWords: ["예", "yes"],
      connected: (name: string, account: string) => `${name} 연결됨 (${account})`,
    };
    expect(await connect(risky, { ...h.deps, texts })).toBe(0);
    expect(h.out.at(-1)).toBe("카톡 연결됨 (team-a-bot)");
    expect(h.prompter.asked.at(-1)?.question).toBe(CLI_TEXTS.confirmQuestion);
    await h.cleanup();

    const english = await setup(["team-a", GOOD_TOKEN, "", "예"], [risky]);
    expect(await connect(risky, english.deps)).toBe(1);
    expect(english.store.entries().size).toBe(0);
  });

  test("an abort while verifying saves nothing and removes the state dir it created", async () => {
    const controller = new AbortController();
    const verifying = Promise.withResolvers<VerifyContext>();
    const base = fakeService("slack");
    const hanging = {
      ...base,
      verify: (ctx: VerifyContext) => {
        verifying.resolve(ctx);
        return new Promise<{ account: string }>(() => {});
      },
    };
    const h = await setup(["team-a", GOOD_TOKEN, ""], [hanging]);
    const attempt = connect(hanging, { ...h.deps, signal: controller.signal });
    const ctx = await verifying.promise;
    expect(await exists(stateDirOf(h.configDir, "slack"))).toBe(true);
    ctx.log("still verifying");
    controller.abort();
    expect(await rejectionOf(attempt)).toMatchObject({ name: "AbortError" });
    // The verify sees the cancel, and its late lines go nowhere.
    expect(ctx.signal?.aborted).toBe(true);
    ctx.log("verified anyway");
    expect(h.err).toEqual(["still verifying"]);
    expect(h.store.entries().size).toBe(0);
    expect((await readConfig(h.configDir)).services.size).toBe(0);
    expect(await exists(stateDirOf(h.configDir, "slack"))).toBe(false);
  });

  test("a failed verify keeps a state dir that was there before the attempt", async () => {
    const h = await setup(["team-a", "wrong-token", "", "team-a", "wrong-token", ""]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(await exists(stateDirOf(h.configDir, "slack"))).toBe(false);
    await mkdir(stateDirOf(h.configDir, "slack"), { recursive: true });
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(await exists(stateDirOf(h.configDir, "slack"))).toBe(true);
  });
});

describe("termsg disconnect and status", () => {
  test("disconnect removes the config entry and every stored secret", async () => {
    const h = await setup(["team-a", GOOD_TOKEN, ""], [slack, fakeService("discord")]);
    await runCli(["connect", "slack"], h.deps);
    expect(await runCli(["disconnect", "slack"], h.deps)).toBe(0);
    expect(h.store.entries().size).toBe(0);
    expect((await readConfig(h.configDir)).services.size).toBe(0);
    expect(h.out.at(-1)).toBe("Disconnected 슬랙 (slack)");
  });

  test("status shows each service and its account but never a secret value", async () => {
    const h = await setup(["team-a", GOOD_TOKEN, ""], [slack, fakeService("discord")]);
    await runCli(["connect", "slack"], h.deps);
    h.out.length = 0;
    expect(await runCli(["status"], h.deps)).toBe(0);
    expect(h.out).toEqual([
      "슬랙 (slack): connected as team-a-bot",
      "디코 (discord): not connected",
    ]);
    expect(h.out.join("\n")).not.toContain(GOOD_TOKEN);
  });
});
