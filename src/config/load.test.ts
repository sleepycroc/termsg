import { afterEach, describe, expect, test } from "bun:test";
import { stat } from "node:fs/promises";
import type { AdapterContext } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { chatId } from "../core/types.ts";
import { runCli } from "../main.ts";
import { createDemoAdapter } from "../services/demo/adapter.ts";
import { DEMO_SEED } from "../services/demo/data.ts";
import { stateDirOf } from "./file.ts";
import {
  fakeService,
  FIXED_NOW,
  GOOD_TOKEN,
  harness,
  rejectionOf,
  type Harness,
} from "./fixtures.test-support.ts";
import { loadAdapters, loadService } from "./load.ts";

let current: Harness | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

describe("loadAdapters", () => {
  test("builds only connected services, with stored credentials and a state dir", async () => {
    const contexts: AdapterContext[] = [];
    const slack = fakeService("slack");
    const recording = {
      ...slack,
      create: (ctx: AdapterContext) => {
        contexts.push(ctx);
        return slack.create(ctx);
      },
    };
    current = await harness({
      services: [recording, fakeService("discord"), fakeService("mail")],
      answers: ["team-a", GOOD_TOKEN, "a"],
    });
    await runCli(["connect", "slack"], current.deps);

    const { adapters, accounts, failures } = await loadAdapters(current.deps);
    expect([...adapters.keys()]).toEqual(["slack"]);
    expect([...accounts]).toEqual([["slack", "team-a-bot"]]);
    expect(failures.size).toBe(0);
    expect(contexts.map((c) => c.credentials)).toEqual([
      { workspace: "team-a", mode: "a", token: GOOD_TOKEN },
    ]);
    expect(contexts[0]?.stateDir).toBe(stateDirOf(current.configDir, "slack"));
    expect((await stat(stateDirOf(current.configDir, "slack"))).isDirectory()).toBe(true);
  });

  test("a missing secret or a throwing adapter becomes a failing stand-in", async () => {
    current = await harness({
      services: [
        fakeService("slack"),
        fakeService("discord", {
          create: () => {
            throw new Error("boom");
          },
        }),
      ],
      answers: ["team-a", GOOD_TOKEN, "", "team-b", GOOD_TOKEN, ""],
    });
    await runCli(["connect", "slack"], current.deps);
    await runCli(["connect", "discord"], current.deps);
    await current.store.delete("slack", "token");

    const { adapters, failures } = await loadAdapters(current.deps);
    expect([...failures]).toEqual([
      ["slack", "auth"],
      ["discord", "unavailable"],
    ]);
    expect(await rejectionOf(adapters.get("slack")?.listChats())).toMatchObject({
      kind: "auth",
      message: "could not start: Token is missing from the keychain; run termsg connect slack",
    });
    expect(await rejectionOf(adapters.get("discord")?.listChats())).toMatchObject({
      kind: "unavailable",
      message: "could not start: boom",
    });
    expect(
      await rejectionOf(adapters.get("discord")?.send(chatId("discord-1"), "hi")),
    ).toMatchObject({
      kind: "not_sent",
    });
  });

  test("a working service is unaffected by a failing one", async () => {
    current = await harness({
      services: [
        fakeService("slack", {
          create: () => createDemoAdapter("slack", DEMO_SEED.slack, () => FIXED_NOW),
        }),
        fakeService("discord", {
          create: () => {
            throw new AdapterError("permission", "no access");
          },
        }),
      ],
      answers: ["team-a", GOOD_TOKEN, "", "team-b", GOOD_TOKEN, ""],
    });
    await runCli(["connect", "slack"], current.deps);
    await runCli(["connect", "discord"], current.deps);
    const { adapters, failures } = await loadAdapters(current.deps);
    expect([...failures]).toEqual([["discord", "permission"]]);
    expect((await adapters.get("slack")?.listChats())?.map((c) => c.title)).toEqual([
      "#general",
      "#dev",
    ]);
    expect(await rejectionOf(adapters.get("discord")?.listChats())).toMatchObject({
      kind: "permission",
    });
  });
});

describe("loadService", () => {
  test("builds one saved service with its account, and nothing for an unsaved one", async () => {
    const slack = fakeService("slack");
    const discord = fakeService("discord");
    current = await harness({ services: [slack, discord], answers: ["team-a", GOOD_TOKEN, ""] });
    await runCli(["connect", "slack"], current.deps);
    const loaded = await loadService(slack, current.deps);
    expect(loaded).toMatchObject({ account: "team-a-bot", failure: undefined });
    expect((await loaded?.adapter.listChats())?.map((c) => c.title)).toEqual(["#general", "#dev"]);
    expect(await loadService(discord, current.deps)).toBeUndefined();
  });
});
