import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "../config/accounts.ts";
import { scriptedPrompter } from "../config/fixtures.test-support.ts";
import { loadAdapters, type LoadEnv } from "../config/load.ts";
import type { Adapter } from "../core/adapter.ts";
import { chatId, messageId, type AdapterEvent } from "../core/types.ts";
import { memoryStore } from "../config/store.ts";
import { fakeDefinition, SECRET } from "./connect.test-support.ts";
import { createSession, type Session } from "./session.ts";
import { texts, until } from "./session.test-support.ts";

let root: string | undefined;
let session: Session | undefined;

afterEach(async () => {
  session?.cancel();
  await session?.close();
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
  session = undefined;
});

test("a line submitted while a login is verified reaches neither the transcript nor the navigator", async () => {
  root = await mkdtemp(join(tmpdir(), "termsg-session-"));
  const verifying = Promise.withResolvers<void>();
  const hanging = fakeDefinition("slack", {
    verify: () => {
      verifying.resolve();
      return new Promise(() => {});
    },
  });
  const config: LoadEnv = {
    services: [hanging],
    store: memoryStore(),
    configDir: join(root, "termsg"),
    log: () => {},
  };
  session = createSession({ loaded: await loadAdapters(config), config });
  const running = session;
  running.submit("/연결 슬랙");
  await until(running, (s) => s.prompt === "[슬랙 연결: Workspace] >", "the first field");
  running.submit("team-a");
  await until(running, (s) => s.prompt === "[슬랙 연결: Token] >", "the secret field");
  running.submit(SECRET);
  await verifying.promise;
  await until(running, (s) => s.busy === "verifying", "the verifying state");
  const before = running.snapshot().entries.length;
  running.submit("/홈");
  expect(running.snapshot().entries).toHaveLength(before);
  expect(texts(running.snapshot())).not.toContain("USER /홈");
  expect(running.cancel()).toBe(true);
  await until(running, (s) => texts(s).includes("연결을 취소했어요"), "the cancel notice");
});

test("a disconnected adapter is unsubscribed: its later events reach neither transcript nor unread", async () => {
  root = await mkdtemp(join(tmpdir(), "termsg-session-"));
  const listeners = new Set<(event: AdapterEvent) => void>();
  const base = fakeDefinition("slack");
  const slack = fakeDefinition("slack", {
    create: (ctx) => {
      const adapter: Adapter = base.create(ctx);
      return {
        ...adapter,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    },
  });
  const config: LoadEnv = {
    services: [slack],
    store: memoryStore(),
    configDir: join(root, "termsg"),
    log: () => {},
  };
  const prompter = scriptedPrompter(["team-a", SECRET]);
  await connect(slack, { ...config, prompter, out: () => {}, err: () => {} });
  session = createSession({ loaded: await loadAdapters(config), config });
  const running = session;
  await until(running, (s) => texts(s).some((t) => t.includes("#general")), "the home chats");
  running.submit("/연결해제 슬랙");
  await until(running, (s) => s.prompt === "[슬랙 연결 해제: 예/아니오] >", "the confirmation");
  running.submit("예");
  await until(running, (s) => texts(s).includes("슬랙 연결을 해제했어요"), "the disconnect");
  await until(running, (s) => s.unread === 0, "no unread left");
  expect(listeners.size).toBe(0);
  const entries = running.snapshot().entries.length;
  for (const listen of listeners) {
    listen({
      type: "message",
      message: {
        service: "slack",
        chatId: chatId("C-general"),
        id: messageId("late-1"),
        sender: "김팀장",
        fromMe: false,
        text: "아직 거기 있나요?",
        sentAt: new Date(0),
      },
    });
  }
  expect(running.snapshot().entries).toHaveLength(entries);
  expect(running.snapshot().unread).toBe(0);
});
