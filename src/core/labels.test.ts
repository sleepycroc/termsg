import { describe, expect, test } from "bun:test";
import { chat, message } from "./fixtures.test-support.ts";
import { chatSummary, noticeText } from "./labels.ts";

describe("chatSummary", () => {
  const mom = {
    ...chat("kakao", "엄마", 2),
    lastMessage: message("kakao", "kakao:엄마", "밥 먹었니", 1),
  };

  test("home rows carry the service tag, unread count and last message", () => {
    expect(chatSummary(mom, true)).toBe("[카톡] 엄마 (2) · 밥 먹었니");
  });

  test("list rows omit the service tag; no unread count at zero", () => {
    expect(chatSummary({ ...mom, unread: 0 }, false)).toBe("엄마 · 밥 먹었니");
  });

  test("a chat without messages is just its title", () => {
    expect(chatSummary(chat("slack", "#dev", 0), true)).toBe("[슬랙] #dev");
  });
});

describe("noticeText", () => {
  test("a command hint names the slash command", () => {
    expect(noticeText({ code: "commandHint", query: "카톡", command: "/카톡" })).toBe(
      "'카톡'라는 대화는 없어요. 명령은 /카톡 처럼 / 를 붙여 입력하세요.",
    );
  });
});
