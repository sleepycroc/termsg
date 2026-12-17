import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../../config/accounts.ts";
import { configPath } from "../../config/file.ts";
import { scriptedPrompter } from "../../config/fixtures.test-support.ts";
import { loadService } from "../../config/load.ts";
import { memoryStore } from "../../config/store.ts";
import { DEFAULT_USER_AGENT } from "../../config/user-agent.ts";
import { startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { createSlackService } from "./service.ts";
import {
  D_COOKIE,
  EMAIL,
  EMAIL_CODE,
  serveSignIn,
  sessionTokenOf,
} from "./session.test-support.ts";

let mock: SlackMock;
let root = "";

beforeEach(async () => {
  mock = startSlackMock();
  serveSignIn(mock);
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
  mock.handle("conversations.list", () => ({
    ok: true,
    channels: [{ id: "C1", name: "general", is_member: true }],
  }));
  root = await mkdtemp(join(tmpdir(), "termsg-slack-reload-"));
});

afterEach(async () => {
  await mock.stop();
  await rm(root, { recursive: true, force: true });
});

describe("a Slack session saved by the email code login", () => {
  test("loads again after a restart and reaches Slack with the stored cookie and UA", async () => {
    const definition = createSlackService(mock.options());
    const store = memoryStore();
    const configDir = join(root, "termsg");
    const prompter = scriptedPrompter(["email", "yes", EMAIL, EMAIL_CODE, ""]);
    const out: string[] = [];
    const env = { services: [definition], store, configDir, prompter, err: () => {} };

    expect(await connect(definition, { ...env, out: (text) => out.push(text) })).toBe(0);
    expect(prompter.asked.map((ask) => ask.question)).not.toContain("User OAuth Token (xoxp-...)");
    expect([...store.entries().keys()].toSorted()).toEqual([
      "slack:sessionCookie",
      "slack:sessionToken",
    ]);
    const saved = await readFile(configPath(configDir), "utf8");
    expect(saved).toContain(DEFAULT_USER_AGENT);
    expect(saved).not.toContain(D_COOKIE);
    expect(saved).not.toContain(sessionTokenOf("T1"));

    const restarted = createSlackService(mock.options());
    const loaded = await loadService(restarted, {
      services: [restarted],
      store,
      configDir,
      log: () => {},
    });
    expect(loaded?.failure).toBeUndefined();
    const chats = await loaded?.adapter.listChats();

    expect(chats?.map((chat) => chat.title)).toEqual(["#general"]);
    expect(mock.callsTo("conversations.list")[0]).toMatchObject({
      authorization: `Bearer ${sessionTokenOf("T1")}`,
      cookie: `d=${D_COOKIE}`,
      userAgent: DEFAULT_USER_AGENT,
    });
    await loaded?.adapter.close();
  });
});
