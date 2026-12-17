import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../config/accounts.ts";
import { FIXED_NOW, scriptedPrompter } from "../config/fixtures.test-support.ts";
import { loadAdapters, type LoadEnv } from "../config/load.ts";
import { memoryStore } from "../config/store.ts";
import type { Credentials, LoginContext, LoginMethod, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import type { ServiceId } from "../core/types.ts";
import { createDemoAdapter } from "../services/demo/adapter.ts";
import { DEMO_SEED } from "../services/demo/data.ts";
import type { Clock } from "./clock.ts";
import type { TerminalSize } from "./layout.ts";
import { KEYS, runTui } from "./terminal.test-support.ts";

/** The only token the fake services accept; every test asserts it never shows. */
export const SECRET = "termsg-fake-secret-123";
export const WRONG_SECRET = "termsg-wrong-secret-456";
export const SIZE = { columns: 100, rows: 30 };

/**
 * A service asking a workspace and a secret token. A rejected token is quoted in the error, as a
 * careless service might do, so the flow's masking is what keeps it off the screen.
 */
export function fakeDefinition(
  id: ServiceId,
  overrides: Partial<ServiceDefinition> = {},
): ServiceDefinition {
  return {
    id,
    credentials: [
      { key: "workspace", label: "Workspace", secret: false, help: "팀 이름" },
      { key: "token", label: "Token", secret: true, help: "" },
    ],
    create: () => createDemoAdapter(id, DEMO_SEED[id], () => FIXED_NOW),
    async verify({ credentials }) {
      const token = credentials["token"] ?? "";
      if (token !== SECRET) throw new AdapterError("auth", `token rejected: ${token}`);
      return { account: `${credentials["workspace"] ?? "?"}-bot` };
    },
    ...overrides,
  };
}

export const LOGIN_URL = "http://127.0.0.1:9/authorize?state=fake";

/**
 * A browser login filling `token` that shows `LOGIN_URL` and waits until the test calls `finish`
 * or `fail`; `started` resolves with its context once it waits.
 */
export function gatedLogin(overrides: Partial<LoginMethod> = {}) {
  const started = Promise.withResolvers<LoginContext>();
  const result = Promise.withResolvers<Credentials>();
  const login: LoginMethod = {
    id: "browser",
    label: "브라우저",
    fills: ["token"],
    skips: [],
    provider: () => undefined,
    available: () => true,
    run(ctx) {
      ctx.waiting(LOGIN_URL);
      started.resolve(ctx);
      return result.promise;
    },
    ...overrides,
  };
  return { login, started: started.promise, finish: result.resolve, fail: result.reject };
}

/** The real app on `definitions` with a temporary config dir and a memory store. */
export async function launchConnect(
  definitions: readonly ServiceDefinition[],
  preconnected: readonly ServiceId[] = [],
  { size = SIZE, clock }: { readonly size?: TerminalSize; readonly clock?: Clock } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "termsg-connect-"));
  const store = memoryStore();
  const config: LoadEnv = {
    services: definitions,
    store,
    configDir: join(root, "termsg"),
    log: () => {},
  };
  for (const def of definitions.filter((d) => preconnected.includes(d.id))) {
    const prompter = scriptedPrompter([`team-${def.id}`, SECRET]);
    await connect(def, { ...config, prompter, out: () => {}, err: () => {} });
  }
  const loaded = await loadAdapters(config);
  const options = {
    demo: false,
    mode: "regular" as const,
    ...(clock === undefined ? {} : { clock }),
  };
  const tui = runTui({ loaded, config }, size, options, true);
  return {
    tui,
    store,
    configDir: config.configDir,
    async cleanup() {
      tui.press(KEYS.ctrlC);
      await tui.exited;
      await rm(root, { recursive: true, force: true });
    },
  };
}

export type Connecting = Awaited<ReturnType<typeof launchConnect>>;
export type Tui = Connecting["tui"];

export const waitPrompt = (tui: Tui, prompt: string) =>
  tui.waitFor(() => tui.inputLine() === prompt, `the prompt ${prompt}`);

export const transcript = (tui: Tui) => tui.screen.text();

export const footer = (tui: Tui) => tui.live().footer[0] ?? "";
