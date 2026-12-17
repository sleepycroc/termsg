import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { chatId, type Chat } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { demoWith } from "./session.test-support.ts";
import { KEYS, runTui, seededAdapters } from "./terminal.test-support.ts";

const REGULAR = { columns: 100, rows: 30 };
const HOME_ROW = "1. [카톡] 엄마 (2) · 밥 먹었니";

let running: ReturnType<typeof runTui> | undefined;

function launch(adapters: AdapterMap = createDemoAdapters(() => new Date("2026-12-15T21:30:00Z"))) {
  running = runTui(adapters, REGULAR, { demo: true, mode: "regular" }, true);
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

type Tui = ReturnType<typeof launch>;

const list = (tui: Tui) => tui.live().list.map((row) => row.trimEnd());
const transcript = (tui: Tui) => tui.live().transcript.map((row) => row.trimEnd());

async function ready(tui: Tui, row = HOME_ROW) {
  await tui.waitFor(
    () => tui.screen.text().includes(row) && tui.inputLine() === ">",
    "the home timeline above an idle editor",
  );
}

async function listFor(tui: Tui, keys: string, done: (rows: readonly string[]) => boolean) {
  tui.press(keys);
  await tui.waitFor(() => done(list(tui)), `the list after ${JSON.stringify(keys)}`);
  return list(tui);
}

function fromUserBlock(tui: Tui, line: string): readonly string[] {
  const lines = transcript(tui);
  return lines.slice(lines.lastIndexOf(` ${line}`));
}

describe("chat names after a service word, demo adapter at 100x30", () => {
  test("/카톡 엄 lists 엄마, and Enter opens that chat with no list before it", async () => {
    const tui = launch();
    await ready(tui);
    expect(await listFor(tui, "/카톡 엄", (rows) => rows.length === 1)).toEqual([
      "→ 엄마  (2) · 밥 먹었니",
    ]);
    tui.press(KEYS.enter);
    await tui.waitFor(() => tui.inputLine() === "[카톡 → 엄마] >", "the 엄마 chat");
    await tui.waitFor(
      () => fromUserBlock(tui, "/카톡 엄마").at(-1)?.endsWith("밥 먹었니") === true,
      "messages",
    );
    const shown = fromUserBlock(tui, "/카톡 엄마").filter(Boolean);
    expect(shown[1]).toContain("카톡 · 엄마");
    expect(shown.some((row) => /^\d+\. /.test(row))).toBe(false);
    expect(shown.slice(2).filter(Boolean)).toHaveLength(10);
    expect(shown.filter((row) => row.includes("카톡 · 엄마"))).toHaveLength(1);
  });

  test("/카톡 and a space lists every KakaoTalk chat, newest first", async () => {
    const tui = launch();
    await ready(tui);
    const rows = await listFor(tui, "/카톡 ", (shown) => shown.length === 3);
    expect(rows.map((row) => row.slice(2).split("  ")[0])).toEqual([
      "엄마",
      "대학동기방",
      "김팀장",
    ]);
  });

  test("/kakao 대학 lists 대학동기방, and Tab fills the Korean command and the title", async () => {
    const tui = launch();
    await ready(tui);
    expect(await listFor(tui, "/kakao 대학", (rows) => rows.length === 1)).toEqual([
      "→ 대학동기방  (5) · 콜",
    ]);
    tui.press(KEYS.tab);
    await tui.waitFor(() => tui.inputLine() === "> /카톡 대학동기방", "the filled title");
    expect(list(tui)).toEqual(["→ 대학동기방  (5) · 콜"]);
  });

  test("/카톡 없는방 shows the no-chat row, and submitting it prints the list and the notice", async () => {
    const tui = launch();
    await ready(tui);
    expect(await listFor(tui, "/카톡 없는방", (rows) => rows.length === 1)).toEqual([
      "  일치하는 대화 없음",
    ]);
    tui.press(KEYS.enter);
    await tui.waitFor(() => tui.inputLine() === "[카톡] >", "the KakaoTalk list");
    await tui.waitFor(
      () => fromUserBlock(tui, "/카톡 없는방").includes("'없는방'와 맞는 대화가 없어요."),
      "the no-match notice",
    );
    expect(fromUserBlock(tui, "/카톡 없는방")).toContain("1. 엄마 (2) · 밥 먹었니");
  });
});

test("duplicate titles show their suffix and open the right chat", async () => {
  const { adapters } = seededAdapters({
    kakao: [
      { title: "단톡", unread: 0, messages: [{ sender: "가", text: "첫째 방", minute: 20 }] },
      { title: "단톡 (2)", unread: 0, messages: [{ sender: "나나", text: "둘째 방", minute: 10 }] },
    ],
  });
  const tui = launch(adapters);
  await ready(tui, "1. [카톡] 단톡 · 첫째 방");
  const rows = await listFor(tui, "/카톡 단톡", (shown) => shown.length === 2);
  expect(rows.map((row) => row.slice(2).split("  ")[0])).toEqual(["단톡", "단톡 (2)"]);
  await listFor(tui, KEYS.down, (shown) => shown[1]?.startsWith("→ 단톡 (2)") === true);
  tui.press(KEYS.enter);
  await tui.waitFor(() => tui.inputLine() === "[카톡 → 단톡 (2)] >", "the second 단톡");
  await tui.waitFor(
    () => fromUserBlock(tui, "/카톡 단톡 (2)").at(-1)?.endsWith("둘째 방") === true,
    "its message",
  );
});

describe("a service whose list is not known yet", () => {
  const offline = () => Promise.reject(new AdapterError("network", "offline"));

  test("/슬랙 shows 불러오는 중… until the background load lands, then the channels", async () => {
    let calls = 0;
    const later = Promise.withResolvers<Chat[]>();
    const tui = launch(
      demoWith("slack", {
        listChats: () => {
          calls += 1;
          return calls === 1 ? offline() : later.promise;
        },
      }),
    );
    await ready(tui);
    expect(await listFor(tui, "/슬랙 ", (rows) => rows.length === 1)).toEqual(["  불러오는 중…"]);
    const general: Chat = {
      service: "slack",
      id: chatId("C1"),
      title: "#general",
      unread: 0,
    };
    later.resolve([general]);
    await tui.waitFor(() => list(tui)[0] === "→ #general", "the loaded channel");
    expect(calls).toBe(2);
  });

  test("a failing load shows 불러오지 못했어요", async () => {
    const tui = launch(demoWith("slack", { listChats: offline }));
    await ready(tui);
    expect(await listFor(tui, "/슬랙 ", (rows) => rows[0] === "  불러오지 못했어요")).toEqual([
      "  불러오지 못했어요",
    ]);
  });
});
