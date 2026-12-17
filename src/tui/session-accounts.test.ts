import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAdapters, type LoadEnv } from "../config/load.ts";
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
