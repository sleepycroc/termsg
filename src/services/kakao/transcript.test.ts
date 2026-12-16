import { describe, expect, test } from "bun:test";
import { chatId } from "../../core/types.ts";
import { ChatWindow } from "./chat-window.ts";
import { FakeKakao, NOW, WINDOW } from "./fake-kakao.test-support.ts";
import { ME, sideOf, toMessages } from "./transcript.ts";

describe("bubble direction", () => {
  test.each([
    ["mine when closer to the right edge", { x: 330, width: 150 }, "mine"],
    ["mine when a scroll bar widens the right margin", { x: 300, width: 150 }, "mine"],
    ["theirs when closer to the left edge", { x: 160, width: 150 }, "theirs"],
    ["a separator when the margins nearly match", { x: 195, width: 200 }, "center"],
  ] as const)("is %s", (_name, bubble, side) => {
    expect(sideOf({ ...bubble, y: 0, height: 30 }, WINDOW)).toBe(side);
  });
});

describe("transcript parsing", () => {
  function transcript() {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마", [
      kakao.dateRow("2026년 12월 15일 월요일"),
      kakao.bubbleRow({ side: "theirs", sender: "엄마", text: "밥 먹었니" }),
      kakao.bubbleRow({ side: "theirs", text: "어디야", clock: "오후 9:58" }),
      kakao.bubbleRow({ side: "center", text: "엄마님이 사진을 보냈습니다." }),
      kakao.bubbleRow({ side: "mine", text: "곧 가", clock: "오후 10:01" }),
      kakao.bubbleRow({ side: "mine", text: `${"가".repeat(500)}…` }),
    ]);
    return { kakao, room };
  }

  test("reads sender, text, direction and time of each bubble, oldest first", () => {
    const { room } = transcript();
    expect(new ChatWindow(room.window).read(100, NOW)).toEqual([
      {
        sender: "엄마",
        text: "밥 먹었니",
        mine: false,
        sentAt: new Date(2026, 11, 15, 21, 58),
        dated: true,
      },
      {
        sender: "엄마",
        text: "어디야",
        mine: false,
        sentAt: new Date(2026, 11, 15, 21, 58),
        dated: true,
      },
      { sender: ME, text: "곧 가", mine: true, sentAt: new Date(2026, 11, 15, 22, 1), dated: true },
      {
        sender: ME,
        text: `${"가".repeat(500)}…`,
        mine: true,
        sentAt: new Date(2026, 11, 15, 22, 1),
        dated: true,
      },
    ]);
  });

  test("walks only the requested number of last rows", () => {
    const { room } = transcript();
    expect(new ChatWindow(room.window).read(2, NOW).map((bubble) => bubble.text)).toEqual([
      "곧 가",
      `${"가".repeat(500)}…`,
    ]);
  });

  test("shows a photo row as a media placeholder", () => {
    const kakao = new FakeKakao();
    const photo = kakao.node({ role: "AXRow" }, [
      kakao.node({ role: "AXImage", frame: { x: 160, y: 0, width: 120, height: 120 } }),
    ]);
    const room = kakao.chatWindow("엄마", [photo]);
    expect(new ChatWindow(room.window).read(10, NOW)).toMatchObject([
      { text: "[사진/이모티콘]", mine: false },
    ]);
  });

  test("tells apart bubbles with the same text and minute on different days", () => {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마", [
      kakao.dateRow("2026년 12월 14일 일요일"),
      kakao.bubbleRow({ side: "theirs", sender: "엄마", text: "ㅇㅇ", clock: "오후 9:00" }),
      kakao.dateRow("2026년 12월 15일 월요일"),
      kakao.bubbleRow({ side: "mine", text: "응", clock: "오후 8:00" }),
      kakao.bubbleRow({ side: "theirs", text: "ㅇㅇ", clock: "오후 9:00" }),
    ]);
    const window = new ChatWindow(room.window);
    const all = window.page(chatId("엄마"), { limit: 10 }, NOW);
    const last = all.at(-1);
    expect(all[0]?.id).not.toBe(last?.id);
    const before =
      last === undefined ? [] : window.page(chatId("엄마"), { limit: 10, before: last.id }, NOW);
    expect(before.map((message) => message.text)).toEqual(["ㅇㅇ", "응"]);
  });

  test("gives repeated identical bubbles distinct ids", () => {
    const bubble = { sender: ME, text: "ㅋ", mine: true, sentAt: NOW, dated: true };
    const [first, second] = toMessages(chatId("엄마"), [bubble, bubble]);
    expect(first?.id).not.toBe(second?.id);
  });
});
