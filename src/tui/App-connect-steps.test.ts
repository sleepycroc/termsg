import { afterEach, describe, expect, test } from "bun:test";
import { readConfig } from "../config/file.ts";
import { MASK } from "./account-texts.ts";
import { manualClock } from "./clock.test-support.ts";
import { footer, SECRET, transcript, waitPrompt, type Connecting } from "./connect.test-support.ts";
import { toMethods } from "./steps.test-support.ts";
import { KEYS } from "./terminal.test-support.ts";

let current: Connecting | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const CODE = "654321";

async function start() {
  const { app, methods } = await toMethods(manualClock(0));
  current = app;
  return { app, methods, tui: app.tui };
}

async function expectNothingSaved(app: Connecting) {
  expect(app.store.entries().size).toBe(0);
  expect((await readConfig(app.configDir)).services.size).toBe(0);
}

describe("/연결 with several login methods", () => {
  test("offers every label and 직접 입력, the first as the Enter default", async () => {
    const { tui } = await start();
    expect(transcript(tui)).toContain(
      "로그인 방법 [이메일 코드/QR/직접 입력] — Enter 는 이메일 코드",
    );
    expect(tui.live().list.map((row) => row.trim())).toEqual(["→ 이메일 코드", "QR", "직접 입력"]);
  });

  test("이메일 코드 asks a masked code, then a multiple choice, then connects", async () => {
    const { tui, app, methods } = await start();
    tui.press(KEYS.enter);
    await waitPrompt(tui, "[슬랙 연결: 이메일 코드] >");
    expect(transcript(tui)).toContain("이메일 코드 — 메일로 받은 6자리");
    tui.submit(CODE);
    await waitPrompt(tui, "[슬랙 연결: 워크스페이스] >");
    const lines = tui.screen.lines().map((line) => line.trimEnd());
    const title = lines.lastIndexOf("워크스페이스");
    expect(lines.slice(title, title + 4)).toEqual([
      "워크스페이스",
      "1. Alpha",
      "2. Beta",
      "3. Gamma",
    ]);
    tui.submit("1,3");
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (team-a-bot)"), "the connected notice");
    await tui.waitFor(() => footer(tui).includes("슬랙"), "slack in the footer");
    expect(methods.codes).toEqual([CODE]);
    expect(methods.chosen).toEqual([["T1", "T3"]]);
    expect(transcript(tui)).toContain(MASK);
    expect(tui.screen.raw()).not.toContain(CODE);
    expect(app.store.entries().get("slack:token")).toBe(SECRET);
  });

  test("a bad choice says the choices and asks again; Enter takes option 1", async () => {
    const { tui, methods } = await start();
    tui.press(KEYS.enter);
    await waitPrompt(tui, "[슬랙 연결: 이메일 코드] >");
    tui.submit(CODE);
    await waitPrompt(tui, "[슬랙 연결: 워크스페이스] >");
    tui.submit("7");
    await tui.waitFor(
      (t) => t.includes("다음 중에서 골라 주세요: Alpha, Beta, Gamma, 전체"),
      "the choices",
    );
    await waitPrompt(tui, "[슬랙 연결: 워크스페이스] >");
    tui.submit("전체");
    await tui.waitFor((t) => t.includes("슬랙 연결됨"), "the connected notice");
    expect(methods.chosen).toEqual([["T1", "T2", "T3"]]);
  });

  test("/취소 during ask aborts the login and saves nothing", async () => {
    const { tui, app, methods } = await start();
    tui.press(KEYS.enter);
    const ctx = await methods.started;
    await waitPrompt(tui, "[슬랙 연결: 이메일 코드] >");
    tui.submit("/취소");
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await waitPrompt(tui, ">");
    expect(ctx.signal.aborted).toBe(true);
    await expectNothingSaved(app);
  });

  test("/취소 during choose aborts the login and saves nothing", async () => {
    const { tui, app, methods } = await start();
    tui.press(KEYS.enter);
    await waitPrompt(tui, "[슬랙 연결: 이메일 코드] >");
    tui.submit(CODE);
    await waitPrompt(tui, "[슬랙 연결: 워크스페이스] >");
    tui.submit("/취소");
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    expect((await methods.started).signal.aborted).toBe(true);
    expect(methods.chosen).toEqual([]);
    await expectNothingSaved(app);
  });
});
