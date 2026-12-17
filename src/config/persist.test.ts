import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterContext, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { runCli } from "../main.ts";
import { readConfig } from "./file.ts";
import { loadAdapters } from "./load.ts";
import { fakeService, GOOD_TOKEN, harness, type Harness } from "./fixtures.test-support.ts";

let current: Harness | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

function capturing() {
  const contexts: AdapterContext[] = [];
  const base = fakeService("slack");
  const def: ServiceDefinition = {
    ...base,
    create: (ctx) => {
      contexts.push(ctx);
      return base.create(ctx);
    },
  };
  return { def, contexts };
}

test("a hidden secret no login filled does not stop the service from loading", async () => {
  const base = fakeService("slack");
  const def: ServiceDefinition = {
    ...base,
    credentials: [
      ...base.credentials,
      { key: "refresh", label: "Refresh", secret: true, help: "", hidden: true },
    ],
  };
  current = await harness({ services: [def], answers: ["team-a", GOOD_TOKEN, ""] });
  expect(await runCli(["connect", "slack"], current.deps)).toBe(0);
  expect((await loadAdapters(current.deps)).failures.size).toBe(0);
});

describe("AdapterContext.saveCredentials", () => {
  test("a running adapter's update reaches the store and the config, and load reads it", async () => {
    const { def, contexts } = capturing();
    current = await harness({ services: [def], answers: ["team-a", GOOD_TOKEN, "a"] });
    const h = current;
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    await loadAdapters(h.deps);
    await contexts[0]?.saveCredentials({ token: "rotated", workspace: "team-b", bogus: "x" });

    expect([...h.store.entries()]).toEqual([["slack:token", "rotated"]]);
    expect((await readConfig(h.configDir)).services.get("slack")).toEqual({
      account: "team-a-bot",
      fields: { workspace: "team-b", mode: "a" },
    });
    await loadAdapters(h.deps);
    expect(contexts[1]?.credentials).toEqual({ workspace: "team-b", mode: "a", token: "rotated" });
  });

  test("an update after a disconnect writes nothing back", async () => {
    const { def, contexts } = capturing();
    current = await harness({ services: [def], answers: ["team-a", GOOD_TOKEN, ""] });
    const h = current;
    await runCli(["connect", "slack"], h.deps);
    await loadAdapters(h.deps);
    await runCli(["disconnect", "slack"], h.deps);
    await contexts[0]?.saveCredentials({ token: "rotated", workspace: "team-b" });
    expect(h.store.entries().size).toBe(0);
    expect((await readConfig(h.configDir)).services.size).toBe(0);
  });

  test("while verifying it changes only what a successful connect saves", async () => {
    const base = fakeService("slack");
    let fail = true;
    const rotating: ServiceDefinition = {
      ...base,
      async verify(ctx) {
        await ctx.saveCredentials({ token: "rotated", bogus: "x" });
        expect(ctx.credentials).toEqual({ workspace: "team-a", token: "rotated" });
        if (fail) throw new AdapterError("auth", "expired");
        return { account: "rotated-bot" };
      },
    };
    current = await harness({
      services: [rotating],
      answers: ["team-a", GOOD_TOKEN, "", "team-a", GOOD_TOKEN, ""],
    });
    const h = current;
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(h.store.entries().size).toBe(0);
    fail = false;
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect([...h.store.entries()]).toEqual([["slack:token", "rotated"]]);
  });
});
