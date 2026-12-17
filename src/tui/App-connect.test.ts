import { afterEach, describe, expect, test } from "bun:test";
import { readConfig } from "../config/file.ts";
import type { ServiceId } from "../core/types.ts";
import { MASK } from "./account-texts.ts";
import {
  fakeDefinition,
  footer,
  launchConnect,
  SECRET,
  transcript,
  waitPrompt,
  WRONG_SECRET,
  type Connecting,
} from "./connect.test-support.ts";
import { KEYS } from "./terminal.test-support.ts";

let current: Connecting | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const broken = fakeDefinition("discord", {
  create: () => {
    throw new Error("adapter exploded");
  },
});

async function launch(preconnected: readonly ServiceId[] = ["slack", "discord"]) {
  current = await launchConnect(
    [fakeDefinition("slack"), broken, fakeDefinition("kakao")],
    preconnected,
  );
  await waitPrompt(current.tui, ">");
  return current;
}

/** The secret appears nowhere: not on screen or in the scrollback, nor in anything written. */
function expectNoSecret(app: Connecting, secret = SECRET) {
  expect(transcript(app.tui)).not.toContain(secret);
  expect(app.tui.screen.raw()).not.toContain(secret);
}

describe("/연결 without a service", () => {
  test("lists every service with its status and waits for a pick", async () => {
    const { tui } = await launch();
    tui.submit("/연결");
    await waitPrompt(tui, "[연결 선택] >");
    const lines = tui.live().transcript.map((line) => line.trimEnd());
    expect(lines.slice(-5)).toEqual([
      "연결",
      "1. 슬랙  ● 연결됨 (team-slack-bot)",
      "2. 디코  ! 오류: unavailable",
      "3. 카톡  ○ 연결 안 됨",
      "번호나 이름으로 고르세요. 그만두려면 Esc 나 /취소",
    ]);
    expect(tui.live().list.map((row) => row.trimEnd())).toEqual([
      "→ 슬랙  ● 연결됨 (team-slack-bot)",
      "  디코  ! 오류: unavailable",
      "  카톡  ○ 연결 안 됨",
    ]);
  });

  test("a number picks the service, and the pick never reaches the navigator", async () => {
    const { tui } = await launch();
    tui.submit("/연결");
    await waitPrompt(tui, "[연결 선택] >");
    tui.submit("3");
    await waitPrompt(tui, "[카톡 연결: Workspace] >");
    expect(transcript(tui)).not.toContain("3번은 없어요");
  });

  test("the first Esc closes the list, the second leaves pick mode", async () => {
    const { tui } = await launch();
    tui.submit("/연결");
    await waitPrompt(tui, "[연결 선택] >");
    tui.press(KEYS.escape);
    await tui.waitFor(() => tui.live().list.length === 0, "the closed list");
    expect(tui.inputLine()).toBe("[연결 선택] >");
    tui.press(KEYS.escape);
    await waitPrompt(tui, ">");
    expect(tui.live().transcript.at(-1)?.trimEnd()).toBe("연결을 취소했어요");
  });
});

describe("/연결 <service>", () => {
  test("asks both fields, hides the secret, verifies, and the chats open without a restart", async () => {
    const app = await launch(["discord"]);
    const { tui } = app;
    expect(footer(tui)).not.toContain("슬랙");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    expect(transcript(tui)).toContain("Workspace — 팀 이름");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.press(SECRET);
    await waitPrompt(tui, `[슬랙 연결: Token] > ${"•".repeat(SECRET.length)}`);
    tui.press(KEYS.enter);
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (team-a-bot)"), "the connected notice");
    await tui.waitFor(() => footer(tui).includes("슬랙"), "slack in the footer");
    // Home was showing, so it reloads with the new service's chats.
    await tui.waitFor((t) => t.includes("[슬랙] #general"), "slack chats on home");
    expect(tui.screen.lines().map((line) => line.trim())).toContain(MASK);

    tui.submit("/슬랙");
    await tui.waitFor((t) => t.includes("2. #dev · 배포 끝났어요"), "the slack list");
    expect((await readConfig(app.configDir)).services.get("slack")).toEqual({
      account: "team-a-bot",
      fields: { workspace: "team-a" },
    });
    expect(app.store.entries().get("slack:token")).toBe(SECRET);
    expectNoSecret(app);
  });

  test("lines typed in the flow stay out of ↑ history", async () => {
    const app = await launch([]);
    const { tui } = app;
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.submit(SECRET);
    await tui.waitFor((t) => t.includes("슬랙 연결됨"), "the connected notice");
    await waitPrompt(tui, ">");
    tui.press(KEYS.up);
    await waitPrompt(tui, "> /연결 슬랙");
    tui.press(KEYS.up);
    await tui.waitFor(() => tui.inputLine() === "> /연결 슬랙", "nothing older");
    expectNoSecret(app);
  });

  test("a rejected login shows 연결 실패, saves nothing and adds no adapter", async () => {
    const app = await launch([]);
    const { tui } = app;
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.submit(WRONG_SECRET);
    await tui.waitFor((t) => t.includes("연결 실패"), "the failure");
    await waitPrompt(tui, ">");
    expect(transcript(tui)).toContain(`슬랙 연결 실패: auth: token rejected: ${MASK}`);
    expect(footer(tui)).not.toContain("슬랙");
    expect(app.store.entries().size).toBe(0);
    expect((await readConfig(app.configDir)).services.size).toBe(0);
    expectNoSecret(app, WRONG_SECRET);
  });

  test("/취소 mid-flow saves nothing, and the next line goes to the navigator again", async () => {
    const app = await launch([]);
    const { tui } = app;
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.submit("/취소");
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await waitPrompt(tui, ">");
    expect((await readConfig(app.configDir)).services.size).toBe(0);
    tui.submit("/슬랙");
    await waitPrompt(tui, "[슬랙] >");
  });
});
