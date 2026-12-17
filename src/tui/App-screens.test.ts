import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { helpEntries } from "../core/input.ts";
import { chatId, messageId, type Message } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { COLORS } from "./theme.ts";
import { KEYS, runTui, seededAdapters } from "./terminal.test-support.ts";

let running: ReturnType<typeof runTui> | undefined;

function launch(adapters: AdapterMap) {
  running = runTui(adapters, { columns: 80, rows: 24 });
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const demo = () => createDemoAdapters(() => new Date("2026-12-15T21:30:00Z"));
const ERROR_FG = Number.parseInt(COLORS.error.slice(1), 16);
type Tui = ReturnType<typeof launch>;

const shows = (tui: Tui, text: string) =>
  tui.waitFor(
    () => tui.live().transcript.some((line) => line.trimEnd() === text),
    JSON.stringify(text),
  );

function rowsAfterBlock(tui: Tui, line: string): readonly string[] {
  const rows = tui.live().transcript.map((row) => row.trimEnd());
  return rows.slice(rows.lastIndexOf(` ${line}`) + 1).filter((row) => row.trim() !== "");
}

const kakaoMessage = (id: string, sender: string, text: string): Message => ({
  service: "kakao",
  chatId: chatId(id),
  id: messageId(`${id}-${text}`),
  sender,
  fromMe: false,
  text,
  sentAt: new Date("2026-12-15T22:00:00Z"),
});

describe("outputs in the transcript", () => {
  test("/도움 prints 도움말 and every help entry under the line", async () => {
    const tui = launch(demo());
    await shows(tui, "1. [카톡] 엄마 (2) · 밥 먹었니");
    tui.submit("/도움");
    await shows(tui, "도움말");
    const entries = helpEntries().map((e) => `${e.commands.join(" ")}  ${e.description}`);
    await tui.waitFor(
      () => rowsAfterBlock(tui, "/도움").length === entries.length + 1,
      "every entry",
    );
    expect(rowsAfterBlock(tui, "/도움")).toEqual(["도움말", ...entries]);
  });

  test("an ambiguous name prints the hint and the candidates, and a number picks one", async () => {
    const tui = launch(demo());
    await shows(tui, "1. [카톡] 엄마 (2) · 밥 먹었니");
    tui.submit("방");
    await shows(tui, "2. [카톡] 대학동기방 (5) · 콜");
    expect(rowsAfterBlock(tui, "방")).toEqual([
      "'방'와 맞는 대화가 여러 개예요. 번호로 골라 주세요.",
      "1. [디코] 게임방 (4) · 11시 가능",
      "2. [카톡] 대학동기방 (5) · 콜",
    ]);
    tui.submit("2");
    await shows(tui, "카톡 · 대학동기방");
    await tui.waitFor(() => tui.inputLine() === "[카톡 → 대학동기방] >", "the chat prompt");
  });

  test("a failed send prints the latest block ending in 전송 실패, then its error, in the error color", async () => {
    const adapters = new Map(demo());
    const kakao = adapters.get("kakao");
    if (kakao === undefined) throw new Error("no demo kakao adapter");
    adapters.set("kakao", {
      ...kakao,
      send: () => Promise.reject(new AdapterError("network", "offline")),
    });
    const tui = launch(adapters);
    await shows(tui, "1. [카톡] 엄마 (2) · 밥 먹었니");
    tui.submit("엄마");
    await shows(tui, "엄마 09:00  밥 먹었니");
    tui.submit("안녕");
    await shows(tui, "[카톡] network: offline");
    const after = rowsAfterBlock(tui, "안녕");
    expect(after[0]).toBe("카톡 · 엄마");
    expect(after).toHaveLength(13);
    expect(after.slice(-3)).toEqual([
      expect.stringMatching(/^엄마 \d\d:\d\d  밥 먹었니$/),
      "나  전송 실패  안녕",
      "[카톡] network: offline",
    ]);
    const content = tui.screen.content();
    for (const start of ["나  전송 실패", "[카톡] network"]) {
      const row = content.findLastIndex((line) => line.startsWith(start));
      expect(tui.screen.cell(row, 0).foreground).toBe(ERROR_FG);
    }
  });

  test("messages of other people append to the open chat; other chats print a notification", async () => {
    const { adapters, emit } = seededAdapters({
      kakao: [
        { title: "엄마", unread: 2, messages: [{ sender: "엄마", text: "밥 먹었니", minute: 1 }] },
        { title: "아빠", unread: 0, messages: [{ sender: "아빠", text: "주말에 와", minute: 2 }] },
      ],
    });
    const tui = launch(adapters);
    await shows(tui, "1. [카톡] 아빠 · 주말에 와");
    const unread = (count: number) =>
      tui.waitFor(
        () => tui.live().footer[1]?.startsWith(`안 읽음 ${count} `) === true,
        `안 읽음 ${count}`,
      );
    await unread(2);
    tui.submit("엄마");
    await shows(tui, "엄마 00:01  밥 먹었니");
    await tui.waitFor(() => tui.inputLine() === "[카톡 → 엄마] >", "the chat prompt");
    await unread(0);
    emit({ type: "message", message: kakaoMessage("kakao-1", "엄마", "늦지 마") });
    await shows(tui, `엄마 ${clockOf("2026-12-15T22:00:00Z")}  늦지 마`);
    emit({ type: "message", message: kakaoMessage("kakao-2", "아빠", "전화해") });
    await shows(tui, "[카톡 아빠] 아빠: 전화해");
    await unread(1);
  });
});

describe("wrapping in the transcript", () => {
  test("a long message wraps at spaces, so its rows joined by a space give the line back", async () => {
    const text = "이번 주말에 다 같이 모여서 dinner at Gangnam station 어때 장소는 나중에 정해요";
    const { adapters } = seededAdapters({
      kakao: [{ title: "엄마", unread: 0, messages: [{ sender: "엄마", text, minute: 1 }] }],
    });
    running = runTui(adapters, { columns: 40, rows: 24 });
    const tui = running;
    await shows(tui, "장소는 나중에 정해요");
    tui.submit("엄마");
    await tui.waitFor(() => {
      const shown = rowsAfterBlock(tui, "엄마");
      return shown[0] === "카톡 · 엄마" && shown.at(-1)?.endsWith("정해요") === true;
    }, "the chat header and the whole message");
    const rows = rowsAfterBlock(tui, "엄마").slice(1);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.join(" ")).toBe(`엄마 00:01  ${text}`);
    for (const row of rows) expect(Bun.stringWidth(row)).toBeLessThan(40);
  });
});

function clockOf(iso: string): string {
  const date = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
