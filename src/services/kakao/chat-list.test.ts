import { describe, expect, test } from "bun:test";
import { ChatListWindow } from "./chat-list.ts";
import { FakeKakao, NOW } from "./fake-kakao.test-support.ts";

function scan(kakao: FakeKakao) {
  return new ChatListWindow(kakao.main).scan(NOW).map(({ title, preview, at, unread }) => ({
    title,
    preview,
    at,
    unread,
  }));
}

describe("chat list scan", () => {
  test("reads each row's title, preview, time and unread count", () => {
    const kakao = new FakeKakao();
    kakao.setList([
      { name: "엄마", preview: "밥 먹었니", time: "오후 8:12", unread: 2 },
      { name: "김팀장", preview: "내일 봐요", time: "어제" },
    ]);
    expect(scan(kakao)).toEqual([
      { title: "엄마", preview: "밥 먹었니", at: new Date(2026, 11, 16, 20, 12), unread: 2 },
      { title: "김팀장", preview: "내일 봐요", at: new Date(2026, 11, 15), unread: 0 },
    ]);
  });

  test("drops the kind prefix the list puts before a room name", () => {
    const kakao = new FakeKakao();
    kakao.setList([{ name: "팀채팅, 개발팀", preview: "배포 완료" }]);
    expect(scan(kakao).map((chat) => chat.title)).toEqual(["개발팀"]);
  });

  test("reads month-day stamps as last year when they would be in the future", () => {
    const kakao = new FakeKakao();
    kakao.setList([{ name: "동기", preview: "ㅋㅋ", time: "12월 20일" }]);
    expect(scan(kakao)[0]?.at).toEqual(new Date(2025, 11, 20));
  });

  test("returns nothing while the screen is locked", () => {
    const kakao = new FakeKakao();
    kakao.setList([{ name: "엄마" }]);
    kakao.world.locked = true;
    expect(scan(kakao)).toEqual([]);
  });
});
