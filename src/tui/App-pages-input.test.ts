import { afterEach, describe, expect, test } from "bun:test";
import { BAD_PAGE_SIZE } from "./account-texts.ts";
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
import { demoWith } from "./session.test-support.ts";
import { KEYS } from "./terminal.test-support.ts";

let running: Tui | undefined;

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

const BAD_COUNT = "1부터 100 사이 숫자로 적어 주세요";

describe("/이전 and /다음 input rules", () => {
  test.each(["/이전 0", "/이전 101", "/이전 abc"])(
    "%s prints the bad-count notice",
    async (line) => {
      running = launch();
      await home(running);
      await openMom(running);
      expect(await run(running, line, BAD_COUNT)).toEqual([BAD_COUNT]);
    },
  );

  test("/이전 on the home list only says it needs a chat", async () => {
    running = launch();
    await home(running);
    expect(await run(running, "/이전", "대화방에서만 쓸 수 있어요")).toEqual([
      "대화방에서만 쓸 수 있어요",
    ]);
  });

  test("/이 lists /이전, and Enter on it pages back by the default count", async () => {
    running = launch();
    const tui = running;
    await home(tui);
    await openMom(tui);
    tui.press("/이");
    await tui.waitFor(() => tui.live().list.some((row) => row.startsWith("  /이전")), "/이전");
    tui.press(KEYS.down);
    await tui.waitFor(() => tui.live().list.some((row) => row.startsWith("→ /이전")), "selected");
    tui.press(KEYS.enter);
    await tui.waitFor(
      () => rowsAfter(tui, "/이전")[0] === "카톡 · 엄마 · 이전 11–20",
      "the older page",
    );
    expect(rowsAfter(tui, "/이전")).toHaveLength(11);
  });
});

describe("the end of history", () => {
  test("KakaoTalk, whose window holds only the loaded rows, adds why the history ends", async () => {
    const adapters = new Map(demo());
    const kakao = adapters.get("kakao");
    if (kakao === undefined) throw new Error("no demo kakao adapter");
    adapters.set("kakao", {
      ...kakao,
      fetchMessages: async (id, page) =>
        page.before === undefined ? kakao.fetchMessages(id, page) : [],
    });
    running = launch(adapters);
    await home(running);
    await openMom(running);
    const notice = "더 이전 대화가 없어요 (카톡은 창에 불러온 메시지까지만 볼 수 있어요)";
    expect(await run(running, "/이전", notice)).toEqual([notice]);
  });

  test("another service only says there is nothing older", async () => {
    running = launch(demoWith("slack", {}));
    await home(running);
    running.submit("#general");
    await running.waitFor(() => running?.inputLine() === "[슬랙 → #general] >", "#general");
    expect(await run(running, "/이전", "더 이전 대화가 없어요")).toEqual(["더 이전 대화가 없어요"]);
  });
});

describe("chatPageSize", () => {
  test("3 opens chats with 3 messages and pages by 3", async () => {
    running = launch(demo(), 3);
    await home(running);
    const opened = await openMom(running);
    expect(opened.slice(1).map(textOf)).toEqual(momBack(1, 3));
    const older = await run(running, "/이전", "카톡 · 엄마 · 이전 4–6");
    expect(older.slice(1).map(textOf)).toEqual(momBack(4, 6));
  });

  test("an invalid value prints one notice at startup and pages by 10", async () => {
    running = launch(demo(), "many");
    const tui = running;
    await home(tui);
    expect(tui.live().transcript.filter((row) => row.trimEnd() === BAD_PAGE_SIZE)).toHaveLength(1);
    expect(await openMom(tui)).toHaveLength(11);
  });
});
