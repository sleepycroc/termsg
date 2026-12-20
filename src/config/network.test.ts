import { afterEach, expect, test } from "bun:test";
import type { NetworkSetup, ServiceDefinition } from "../core/adapter.ts";
import { runCli } from "../main.ts";
import { readConfig, writeConfig } from "./file.ts";
import { GOOD_TOKEN, harness, loginService, type Harness } from "./fixtures.test-support.ts";
import { loadAdapters } from "./load.ts";

const LIBRARY = "/opt/curl/libcurl-impersonate.dylib";
let current: Harness | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

test("config.curlImpersonateLibrary reaches the login, the verify and the adapter, and a connect keeps it", async () => {
  const seen: (NetworkSetup | undefined)[] = [];
  const base = loginService("slack", {
    run: async (ctx) => {
      seen.push(ctx.network);
      return { token: GOOD_TOKEN };
    },
  });
  const recording: ServiceDefinition = {
    ...base,
    verify: (ctx) => {
      seen.push(ctx.network);
      return base.verify(ctx);
    },
    create: (ctx) => {
      seen.push(ctx.network);
      return base.create(ctx);
    },
  };
  current = await harness({ services: [recording], answers: ["team-a", "", "client-1", ""] });
  await writeConfig(current.configDir, { services: new Map(), curlImpersonateLibrary: LIBRARY });

  expect(await runCli(["connect", "slack"], current.deps)).toBe(0);
  await loadAdapters(current.deps);

  const network = { configDir: current.configDir, curlImpersonateLibrary: LIBRARY };
  expect(seen).toEqual([network, network, network]);
  expect((await readConfig(current.configDir)).curlImpersonateLibrary).toBe(LIBRARY);
});
