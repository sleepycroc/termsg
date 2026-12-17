import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readConfig, stateDirOf } from "../config/file.ts";
import type { Adapter } from "../core/adapter.ts";
import { DEMO_REFUSAL, MASK } from "./account-texts.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import {
  fakeDefinition,
  footer,
  launchConnect,
  SECRET,
  SIZE,
  transcript,
  waitPrompt,
  type Connecting,
  type Tui,
} from "./connect.test-support.ts";
import { KEYS, runTui } from "./terminal.test-support.ts";

let current: Connecting | undefined;
let demo: ReturnType<typeof runTui> | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
  demo?.press(KEYS.ctrlC);
  await demo?.exited;
  demo = undefined;
});

const risky = fakeDefinition("kakao", { notice: () => "계정이 제한될 수 있어요." });

async function toConfirmation(tui: Tui) {
  tui.submit("/연결 카톡");
  await waitPrompt(tui, "[카톡 연결: Workspace] >");
  tui.submit("team-a");
  await waitPrompt(tui, "[카톡 연결: Token] >");
  tui.submit(SECRET);
  await waitPrompt(tui, "[카톡 연결: 예/아니오] >");
}

describe("the risk notice", () => {
  test.each([
    ["예", true],
    ["yes", true],
    ["아니오", false],
    ["네", false],
  ])("%s confirms: %p", async (answer, confirmed) => {
    current = await launchConnect([risky]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    await toConfirmation(tui);
    expect(transcript(tui)).toContain("계정이 제한될 수 있어요.");
    tui.submit(answer);
    const outcome = confirmed ? "카톡 연결됨 (team-a-bot)" : "카톡 연결을 그만뒀어요";
    await tui.waitFor((t) => t.includes(outcome), outcome);
    expect(current.store.entries().size).toBe(confirmed ? 1 : 0);
  });

  test("the first Esc closes the 예/아니오 list, the second cancels and saves nothing", async () => {
    current = await launchConnect([risky]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    await toConfirmation(tui);
    await tui.waitFor(() => tui.live().list.length === 2, "the 예/아니오 list");
    tui.press(KEYS.escape);
    await tui.waitFor(() => tui.live().list.length === 0, "the closed list");
    expect(tui.inputLine()).toBe("[카톡 연결: 예/아니오] >");
    tui.press(KEYS.escape);
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    expect(current.store.entries().size).toBe(0);
  });
});

describe("while verifying", () => {
  test("input is locked, Esc aborts, nothing is saved and the new state dir is removed", async () => {
    const verifying = Promise.withResolvers<void>();
    const hanging = fakeDefinition("slack", {
      verify: () => {
        verifying.resolve();
        return new Promise(() => {});
      },
    });
    current = await launchConnect([hanging]);
    const { tui, configDir } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.submit(SECRET);
    await verifying.promise;
    await tui.waitFor(() => tui.live().top.includes("로그인 확인 중…"), "the verifying status");
    tui.press("hello");
    await waitPrompt(tui, "[슬랙 연결] > hello");
    tui.press(KEYS.enter);
    tui.press(KEYS.escape);
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    // The locked Enter kept the text in the editor, under the home prompt again.
    await waitPrompt(tui, "> hello");
    expect(tui.screen.lines().map((line) => line.trim())).not.toContain("hello");
    expect((await readConfig(configDir)).services.size).toBe(0);
    expect(existsSync(stateDirOf(configDir, "slack"))).toBe(false);
  });
});

test("a line break and a trailing backslash in a secret are data, each one more dot", async () => {
  current = await launchConnect([fakeDefinition("slack")]);
  const { tui, store } = current;
  await waitPrompt(tui, ">");
  tui.submit("/연결 슬랙");
  await waitPrompt(tui, "[슬랙 연결: Workspace] >");
  tui.submit("team-a");
  await waitPrompt(tui, "[슬랙 연결: Token] >");
  tui.press("ab");
  tui.press(KEYS.shiftEnter);
  tui.press("c\\");
  await waitPrompt(tui, "[슬랙 연결: Token] > •••••");
  expect(tui.live().input).toHaveLength(1);
  tui.press(KEYS.enter);
  await tui.waitFor((t) => t.includes("연결 실패"), "the rejected token");
  expect(transcript(tui)).toContain(`슬랙 연결 실패: auth: token rejected: ${MASK}`);
  expect(store.entries().size).toBe(0);
});

describe("/연결해제", () => {
  test("아니오 keeps the service; 예 removes it everywhere and leaves its open list", async () => {
    current = await launchConnect([fakeDefinition("slack"), fakeDefinition("mail")], ["slack"]);
    const { tui, store, configDir } = current;
    await waitPrompt(tui, ">");
    tui.submit("/슬랙");
    await waitPrompt(tui, "[슬랙] >");
    tui.submit("/연결해제 슬랙");
    await waitPrompt(tui, "[슬랙 연결 해제: 예/아니오] >");
    expect(transcript(tui)).toContain("슬랙 연결을 해제할까요? 예/아니오");
    tui.submit("아니오");
    await waitPrompt(tui, "[슬랙] >");
    expect(footer(tui)).toContain("슬랙");

    tui.press("/슬랙 ");
    await tui.waitFor(() => tui.live().list[0]?.includes("#general") === true, "known chats");
    tui.press(KEYS.backspace.repeat(4));
    await waitPrompt(tui, "[슬랙] >");

    tui.submit("/연결해제 슬랙");
    await waitPrompt(tui, "[슬랙 연결 해제: 예/아니오] >");
    tui.submit("예");
    await tui.waitFor((t) => t.includes("슬랙 연결을 해제했어요"), "the disconnected notice");
    await waitPrompt(tui, ">");
    expect(footer(tui)).not.toContain("슬랙");
    // Only slack was connected, so its unread chats leave the total with it.
    expect(tui.live().footer[1]).toStartWith("안 읽음 0");
    expect(store.entries().size).toBe(0);
    expect((await readConfig(configDir)).services.size).toBe(0);
    // The chats known of the service went with it.
    tui.press("/슬랙 ");
    await tui.waitFor(() => tui.live().list[0]?.trim() === "불러오지 못했어요", "no stale chats");
  });

  test("reconnecting closes the adapter it replaces", async () => {
    const closed: string[] = [];
    const base = fakeDefinition("slack");
    let built = 0;
    const tracked = fakeDefinition("slack", {
      create: (ctx) => {
        const name = `adapter-${(built += 1)}`;
        const adapter: Adapter = base.create(ctx);
        return { ...adapter, close: async () => void closed.push(name) };
      },
    });
    current = await launchConnect([tracked], ["slack"]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-b");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.submit(SECRET);
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (team-b-bot)"), "the reconnect");
    await tui.waitFor(() => closed.length === 1, "the old adapter closed");
    expect(closed).toEqual(["adapter-1"]);
  });
});

test("demo mode lists the demo services as connected and refuses to change them", async () => {
  demo = runTui(createDemoAdapters(), SIZE, { demo: true, mode: "regular" }, true);
  const tui = demo;
  await waitPrompt(tui, ">");
  tui.submit("/연결");
  await tui.waitFor((t) => t.includes("6. 인스타  ● 연결됨 (데모)"), "the demo status list");
  await waitPrompt(tui, ">");
  const refusals = () => transcript(tui).split(DEMO_REFUSAL).length - 1;
  expect(refusals()).toBe(1);
  tui.submit("/연결 슬랙");
  await tui.waitFor(() => refusals() === 2, "the connect refusal");
  tui.submit("/연결해제 슬랙");
  await tui.waitFor(() => refusals() === 3 && footer(tui).includes("슬랙"), "the refusal");
});
