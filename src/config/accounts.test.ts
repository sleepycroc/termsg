import { afterEach, describe, expect, test } from "bun:test";
import { readFile, stat } from "node:fs/promises";
import { runCli } from "../main.ts";
import { configPath, readConfig } from "./file.ts";
import { fakeService, GOOD_TOKEN, harness, type Harness } from "./fixtures.test-support.ts";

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
      { question: "Mode [a/b] (optional): ", options: { secret: false } },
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
