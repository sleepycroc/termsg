import { afterEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../core/adapter.ts";
import { chatId, messageId } from "../core/types.ts";
import { DEMO_SEED } from "../services/demo/data.ts";
import {
  demo,
  home,
  launch,
  momBack,
  openMom,
  rowsAfter,
  run,
  textOf,
  type Tui,
} from "./pages.test-support.ts";
import { KEYS, seededAdapters } from "./terminal.test-support.ts";

let running: Tui | undefined;

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

function counted() {
  const adapters = new Map(demo());
  const kakao = adapters.get("kakao");
  if (kakao === undefined) throw new Error("no demo kakao adapter");
  const fetches: Parameters<Adapter["fetchMessages"]>[1][] = [];
  adapters.set("kakao", {
    ...kakao,
    fetchMessages: (id, page) => {
      fetches.push(page);
      return kakao.fetchMessages(id, page);
    },
  });
  return { adapters, fetches };
}

const NO_OLDER = "더 이전 대화가 없어요 (카톡은 창에 불러온 메시지까지만 볼 수 있어요)";

describe("paging 엄마's 25 demo messages at 100x30", () => {
  test("opens on the latest 10, pages back by count, then forward without a fetch", async () => {
    const { adapters, fetches } = counted();
    running = launch(adapters);
    const tui = running;
    await home(tui);

    const opened = await openMom(tui);
    expect(opened[0]).toBe("카톡 · 엄마");
    expect(opened.slice(1).map(textOf)).toEqual(momBack(1, 10));

    const older = await run(tui, "/이전", "카톡 · 엄마 · 이전 11–20");
    expect(older.slice(1).map(textOf)).toEqual(momBack(11, 20));
    const three = await run(tui, "/+3", "카톡 · 엄마 · 이전 21–23");
    expect(three.slice(1).map(textOf)).toEqual(momBack(21, 23));
    const short = await run(tui, "/이전", "카톡 · 엄마 · 이전 24–25");
    expect(short.slice(1).map(textOf)).toEqual(momBack(24, 25));
    expect(await run(tui, "/이전", NO_OLDER)).toEqual([NO_OLDER]);
    const fetched = fetches.length;

    const five = await run(tui, "/다음 5", "카톡 · 엄마 · 이전 19–23");
    expect(five.slice(1).map(textOf)).toEqual(momBack(19, 23));
    const ten = await run(tui, "/-", "카톡 · 엄마 · 이전 9–18");
    expect(ten.slice(1).map(textOf)).toEqual(momBack(9, 18));
    const latest = await run(tui, "/다음", "카톡 · 엄마");
    expect(latest.slice(1).map(textOf)).toEqual(momBack(1, 8));
    expect(await run(tui, "/다음", "가장 최근이에요")).toEqual(["가장 최근이에요"]);
    expect(fetches).toHaveLength(fetched);
    expect(fetches.map((page) => page.limit)).toEqual([10, 10, 3, 10, 10]);
  });

  test("a send after paging back prints the latest block again, ending in the sent message", async () => {
    running = launch();
    const tui = running;
    await home(tui);
    await openMom(tui);
    await run(tui, "/이전", "카톡 · 엄마 · 이전 11–20");
    const sent = await run(tui, "네 먹었어요", "카톡 · 엄마");
    expect(sent).toHaveLength(11);
    expect(sent.at(-1)).toMatch(/^나 \d\d:\d\d {2}네 먹었어요$/);
    expect(sent.slice(1, -1).map(textOf)).toEqual(momBack(1, 9));
    const all = tui.live().transcript.filter((row) => /^나 .* 네 먹었어요/.test(row));
    expect(all).toHaveLength(1);
  });

  test("a message arriving while paged back appends one line, and /다음 continues after the last block", async () => {
    const mom = DEMO_SEED.kakao.find((chat) => chat.title === "엄마");
    if (mom === undefined) throw new Error("no demo 엄마");
    const { adapters, emit } = seededAdapters({ kakao: [mom] });
    running = launch(adapters);
    const tui = running;
    await tui.waitFor(() => tui.inputLine() === ">", "the home timeline");
    await openMom(tui);
    await run(tui, "/이전", "카톡 · 엄마 · 이전 11–20");
    emit({
      type: "message",
      message: {
        service: "kakao",
        chatId: chatId("kakao-1"),
        id: messageId("kakao-1-new"),
        sender: "엄마",
        fromMe: false,
        text: "답장 해",
        sentAt: new Date("2026-12-15T21:40:00Z"),
      },
    });
    await tui.waitFor(
      () => rowsAfter(tui, "/이전").at(-1)?.endsWith("답장 해") === true,
      "the line",
    );
    expect(rowsAfter(tui, "/이전")).toHaveLength(12);
    const next = await run(tui, "/다음", "카톡 · 엄마 · 이전 2–11");
    expect(next.slice(1).map(textOf)).toEqual(momBack(1, 10));
  });
});
