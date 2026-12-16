#!/usr/bin/env bun
/**
 * PR evidence for #4 against the real OS keychain: runs `termsg connect`, `status` and
 * `disconnect` through `runCli` with a test-only service definition, a temporary config
 * directory and the keychain service `termsg-qa` (never the real `termsg` items).
 *
 *   bun scripts/qa/keychain-connect.ts
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { configPath } from "../../src/config/file.ts";
import { terminalPrompter } from "../../src/config/prompt.ts";
import { keychainStore } from "../../src/config/store.ts";
import type { ServiceDefinition } from "../../src/core/adapter.ts";
import { AdapterError } from "../../src/core/errors.ts";
import { runCli } from "../../src/main.ts";
import { createDemoAdapter } from "../../src/services/demo/adapter.ts";
import { DEMO_SEED } from "../../src/services/demo/data.ts";

const KEYCHAIN_SERVICE = "termsg-qa";
const SECRET = `qa-token-${crypto.randomUUID()}`;

const qaService: ServiceDefinition = {
  id: "slack",
  credentials: [
    { key: "workspace", label: "Workspace", secret: false, help: "QA workspace name." },
    { key: "token", label: "Token", secret: true, help: "" },
  ],
  create: () => createDemoAdapter("slack", DEMO_SEED.slack, () => new Date()),
  async verify({ credentials }) {
    if (credentials["token"] !== SECRET) throw new AdapterError("auth", "token rejected");
    return { account: `${credentials["workspace"] ?? "?"}-bot` };
  },
};

const keychainItem = () => Bun.secrets.get({ service: KEYCHAIN_SERVICE, name: "slack:token" });
const show = (label: string, value: string) => console.log(`${label}: ${value}`);

const root = await mkdtemp(join(tmpdir(), "termsg-qa-"));
const configDir = join(root, "termsg");
const input = new PassThrough();
input.write(`qa-workspace\n${SECRET}\n`);
input.end();
const deps = {
  services: [qaService],
  store: keychainStore(KEYCHAIN_SERVICE),
  configDir,
  prompter: terminalPrompter(input, { write: (text: string) => process.stdout.write(text) }),
  out: (text: string) => console.log(text),
  err: (text: string) => console.error(text),
  log: () => {},
  startTui: async () => {},
};

try {
  console.log("$ termsg connect slack");
  show("exit", String(await runCli(["connect", "slack"], deps)));
  show(
    "keychain item termsg-qa/slack:token holds the typed token",
    String((await keychainItem()) === SECRET),
  );
  const file = await readFile(configPath(configDir), "utf8");
  show("config.json contains the token", String(file.includes(SECRET)));
  console.log(`config.json:\n${file.trimEnd()}`);

  console.log("\n$ termsg status");
  show("exit", String(await runCli(["status"], deps)));

  console.log("\n$ termsg disconnect slack");
  show("exit", String(await runCli(["disconnect", "slack"], deps)));
  show("keychain item termsg-qa/slack:token after disconnect", String(await keychainItem()));
  console.log(
    `config.json after disconnect:\n${(await readFile(configPath(configDir), "utf8")).trimEnd()}`,
  );
} finally {
  await Bun.secrets.delete({ service: KEYCHAIN_SERVICE, name: "slack:token" });
  await rm(root, { recursive: true, force: true });
}
