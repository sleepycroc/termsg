import { afterEach, describe, expect, test } from "bun:test";
import { qrRows } from "../auth/qr.ts";
import { decodeRows } from "../auth/qr.test-support.ts";
import { readConfig } from "../config/file.ts";
import { TUI_TEXTS } from "./account-texts.ts";
import { manualClock } from "./clock.test-support.ts";
import { SECRET, transcript, waitPrompt, type Connecting } from "./connect.test-support.ts";
import { QR_CAPTION, QR_DATA, toMethods } from "./steps.test-support.ts";
import type { Tui } from "./connect.test-support.ts";

let current: Connecting | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

/** The step rows as drawn, from the caption to the top border; QR rows keep their light spaces. */
function stepRegion(tui: Tui, shown = QR_CAPTION): readonly string[] {
  const lines = tui.screen.lines();
  const caption = lines.findLastIndex((line) => line.trimEnd() === shown);
  const border = lines.findIndex((line, index) => index > caption && line.startsWith("─"));
  return lines.slice(caption, border);
}

const widthOf = (data: string) => Bun.stringWidth(qrRows(data)[0] ?? "");
const QR_WIDTH = widthOf(QR_DATA);
const STEP_TEXT = "휴대폰에서 로그인을 승인하세요";
const NEXT_QR = "https://example.com/ra/termsg-fake-next-9876543210";
const NEXT_CAPTION = "새 QR을 찍으세요";

async function toQr(columns = 100) {
  const clock = manualClock(1_000_000);
  const { app, methods } = await toMethods(clock, { columns, rows: 30 });
  current = app;
  app.tui.submit("QR");
  const ctx = await methods.started;
  await app.tui.waitFor((t) => t.includes(QR_CAPTION), "the QR caption");
  return { app, methods, clock, ctx, tui: app.tui };
}

describe("a login that shows a QR", () => {
  test("draws the QR above the editor with a countdown that moves with the clock", async () => {
    const { tui, clock } = await toQr();
    await tui.waitFor((t) => t.includes("남은 시간 2:05"), "the countdown");
    const region = stepRegion(tui);
    const remaining = region.findIndex((line) => line.startsWith("남은 시간"));
    const rows = region.slice(1, remaining).map((line) => line.slice(0, QR_WIDTH));
    expect(decodeRows(rows)).toBe(QR_DATA);
    expect(tui.live().top).toContain(TUI_TEXTS.loginWorking);
    clock.advance(1_000);
    await tui.waitFor((t) => t.includes("남은 시간 2:04"), "the countdown one second later");
    expect(clock.ticking()).toBe(1);
  });

  test("each show replaces the step: a QR, then text, then a new QR leaves only the newest", async () => {
    const { tui, ctx } = await toQr();
    ctx.show({ kind: "text", text: STEP_TEXT });
    await tui.waitFor((t) => t.includes(STEP_TEXT), "the text step");
    expect(tui.screen.text()).not.toContain(QR_CAPTION);
    expect(tui.screen.text()).not.toMatch(/[▀▄█]/);
    expect(tui.screen.text()).not.toContain("남은 시간");

    ctx.show({ kind: "qr", data: NEXT_QR, caption: NEXT_CAPTION });
    await tui.waitFor((t) => t.includes(NEXT_CAPTION), "the second QR");
    expect(tui.screen.text()).not.toContain(STEP_TEXT);
    expect(tui.screen.text()).not.toContain(QR_CAPTION);
    const rows = stepRegion(tui, NEXT_CAPTION).slice(1);
    expect(decodeRows(rows.map((line) => line.slice(0, widthOf(NEXT_QR))))).toBe(NEXT_QR);
  });

  test("once the login ends, the QR goes and one line stays in the transcript", async () => {
    const { tui, app, clock, methods } = await toQr();
    methods.finish({ token: SECRET });
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (team-a-bot)"), "the connected notice");
    await waitPrompt(tui, ">");
    expect(tui.screen.text()).not.toContain("남은 시간");
    expect(tui.screen.text()).not.toMatch(/[▀▄█]/);
    expect(
      transcript(tui)
        .split("\n")
        .filter((line) => line.trimEnd() === QR_CAPTION),
    ).toHaveLength(1);
    expect(clock.ticking()).toBe(0);
    expect(app.store.entries().get("slack:token")).toBe(SECRET);
  });

  test("/취소 while the QR is shown aborts the login, removes the QR and saves nothing", async () => {
    const { tui, app, ctx, clock } = await toQr();
    tui.submit("/취소");
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await waitPrompt(tui, ">");
    expect(ctx.signal.aborted).toBe(true);
    expect(tui.screen.text()).not.toContain("남은 시간");
    expect(clock.ticking()).toBe(0);
    expect(app.store.entries().size).toBe(0);
    expect((await readConfig(app.configDir)).services.size).toBe(0);
  });

  test("a terminal too narrow for the QR shows the notice and the data as text", async () => {
    const { tui } = await toQr(32);
    await tui.waitFor((t) => t.includes(TUI_TEXTS.qrTooNarrow.slice(0, 10)), "the narrow notice");
    expect(tui.screen.text()).not.toMatch(/[▀▄█]/);
    const region = stepRegion(tui).map((line) => line.trimEnd());
    expect(region[0]).toBe(QR_CAPTION);
    const joined = region.slice(1).join("").replaceAll(" ", "");
    const expected = `${TUI_TEXTS.qrTooNarrow}${QR_DATA}남은 시간 2:05`;
    expect(joined).toBe(expected.replaceAll(" ", ""));
  });
});
