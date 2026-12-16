import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { helpEntries } from "../core/input.ts";
import { chatId, messageId } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { SeedChat } from "../services/demo/data.ts";
import type { TerminalSize } from "./layout.ts";
import { KEYS, regions, runTui, seededAdapters } from "./terminal.test-support.ts";

let running: ReturnType<typeof runTui> | undefined;

function launch(adapters: AdapterMap, size: TerminalSize = { columns: 80, rows: 24 }) {
  running = runTui(adapters, size);
  return running;
}

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const bodyHas = (text: string) => (frame: string) => regions(frame).body.includes(text);
const demo = () => createDemoAdapters(() => new Date("2026-12-15T21:30:00Z"));

const manyChats: readonly SeedChat[] = Array.from({ length: 30 }, (_, index) => ({
  title: `방${index + 1}`,
  unread: 0,
  messages: [{ sender: "친구", text: `메시지 ${index + 1}`, minute: 100 - index }],
}));

const longChat: readonly SeedChat[] = [
  {
    title: "엄마",
    unread: 0,
    messages: Array.from({ length: 20 }, (_, index) => ({
      sender: "엄마",
      text: `줄 ${index + 1}`,
      minute: index,
    })),
  },
];

describe("anchoring at 80x24", () => {
  test("a short chat sits right above the status line with the space above it", async () => {
    const tui = launch(demo());
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("엄마");
    const chat = await tui.waitFor(
      (f) => regions(f).body.at(-1) === "엄마 09:00  밥 먹었니",
      "the newest message on the last body row",
    );
    const { body } = regions(chat);
    expect(body).toHaveLength(19);
    expect(body.slice(-3)).toEqual([
      "나 05:00  오늘 늦어요",
      "엄마 05:02  알겠어",
      "엄마 09:00  밥 먹었니",
    ]);
    expect(body.slice(0, -3).every((line) => line === "")).toBe(true);
  });

  test("a list still starts on the first body row", async () => {
    const tui = launch(demo());
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("/카톡");
    const list = await tui.waitFor(bodyHas("3. 김팀장 · 네 알겠습니다"), "the kakao list");
    expect(regions(list).body.slice(0, 3)).toEqual([
      "1. 엄마 (2) · 밥 먹었니",
      "2. 대학동기방 (5) · 콜",
      "3. 김팀장 · 네 알겠습니다",
    ]);
    expect(regions(list).body.at(-1)).toBe("");
  });
});

describe("help and candidates", () => {
  test("/도움 shows every help entry in the 80x24 body under 도움말", async () => {
    const tui = launch(demo());
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("/도움");
    const help = await tui.waitFor((f) => regions(f).header === "도움말", "the help screen");
    const entries = helpEntries().map((e) => `${e.commands.join(" ")}  ${e.description}`);
    expect(regions(help).body.filter((line) => line !== "")).toEqual(entries);
  });

  test("an ambiguous name shows numbered candidates and a number picks that row", async () => {
    const tui = launch(demo());
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("방");
    const candidates = await tui.waitFor(
      bodyHas("2. [카톡] 대학동기방 (5) · 콜"),
      "the candidates",
    );
    expect(regions(candidates).body.filter((line) => line !== "")).toEqual([
      "1. [디코] 게임방 (4) · 11시 가능",
      "2. [카톡] 대학동기방 (5) · 콜",
    ]);
    expect(regions(candidates).status).toBe("'방'와 맞는 대화가 여러 개예요. 번호로 골라 주세요.");
    tui.submit("2");
    await tui.waitFor((f) => regions(f).header === "카톡 · 대학동기방", "the picked chat");
  });
});

describe("status line", () => {
  test("two failing services at home both appear in the status line", async () => {
    const adapters = new Map(demo());
    for (const service of ["slack", "mail"] as const) {
      const base = adapters.get(service);
      if (base === undefined) throw new Error(`no demo ${service} adapter`);
      adapters.set(service, {
        ...base,
        listChats: () => Promise.reject(new AdapterError("network", "offline")),
      });
    }
    const tui = launch(adapters);
    const home = await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    expect(regions(home).status).toBe("[슬랙] network: offline · [메일] network: offline");
  });

  test("보내는 중… shows while a send is pending", async () => {
    const release = Promise.withResolvers<void>();
    const adapters = new Map(demo());
    const kakao = adapters.get("kakao");
    if (kakao === undefined) throw new Error("no demo kakao adapter");
    adapters.set("kakao", {
      ...kakao,
      send: async (id, text) => {
        await release.promise;
        return kakao.send(id, text);
      },
    });
    const tui = launch(adapters);
    await tui.waitFor(bodyHas("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    tui.submit("엄마");
    await tui.waitFor(bodyHas("엄마 09:00  밥 먹었니"), "the chat");
    tui.submit("안녕");
    await tui.waitFor((f) => regions(f).status === "보내는 중…", "the sending status");
    release.resolve();
    await tui.waitFor(bodyHas("나 21:30  안녕"), "the sent message");
  });
});

describe("scrolling", () => {
  test("a list of 30 chats starts at the top and PageDown reaches the last row to open", async () => {
    const tui = launch(seededAdapters({ kakao: manyChats }).adapters);
    const top = await tui.waitFor(bodyHas("1. [카톡] 방1 · 메시지 1"), "the top of the list");
    expect(regions(top).body).not.toContain("30. [카톡] 방30 · 메시지 30");
    tui.press(KEYS.pageDown);
    const end = await tui.waitFor(bodyHas("30. [카톡] 방30 · 메시지 30"), "the last row");
    expect(regions(end).body.at(-1)).toBe("30. [카톡] 방30 · 메시지 30");
    tui.submit("30");
    await tui.waitFor((f) => regions(f).header === "카톡 · 방30", "the 30th chat");
  });

  test("scrolled up, a new message keeps the view and shows a marker until PageDown", async () => {
    const { adapters, emit } = seededAdapters({ kakao: longChat });
    const tui = launch(adapters, { columns: 40, rows: 12 });
    await tui.waitFor(bodyHas("1. [카톡] 엄마 · 줄 20"), "the home timeline");
    tui.submit("1");
    await tui.waitFor((f) => regions(f).body.at(-1) === "엄마 00:19  줄 20", "the newest line");
    tui.press(KEYS.pageUp);
    const up = await tui.waitFor(
      (f) => !regions(f).body.includes("엄마 00:19  줄 20"),
      "scroll up",
    );
    emit({
      type: "message",
      message: {
        service: "kakao",
        chatId: chatId("kakao-1"),
        id: messageId("kakao-1-new"),
        sender: "엄마",
        fromMe: false,
        text: "새 소식",
        sentAt: new Date("2026-12-15T00:30:00Z"),
      },
    });
    const marked = await tui.waitFor((f) => regions(f).status === "↓ 새 메시지 1", "the marker");
    expect(regions(marked).body).toEqual(regions(up).body);
    tui.press(KEYS.pageDown);
    const short = await tui.waitFor(
      (f) => regions(f).body.at(-1) === "엄마 00:19  줄 20",
      "a page down, one row short of the end",
    );
    expect(regions(short).status).toBe("↓ 새 메시지 1");
    tui.press(KEYS.pageDown);
    const back = await tui.waitFor(
      (f) => regions(f).body.at(-1) === "엄마 00:30  새 소식",
      "following again",
    );
    expect(regions(back).status).toBe("");
  });
});
