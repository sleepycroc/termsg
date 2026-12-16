import { describe, expect, test } from "bun:test";
import { chat, feed, only, type } from "./fixtures.test-support.ts";
import type { Step } from "./navigation.ts";
import { home, kakaoList, mom } from "./navigator.test-support.ts";

const hint = (from: Step, line: string, command: string) =>
  expect(only(type(from, line), "notice")[0]?.notice).toEqual({
    code: "commandHint",
    query: line,
    command,
  });

describe("a command word typed without its slash", () => {
  test("at home suggests the Korean slash command with the rest of the text", () => {
    hint(home(), "카톡", "/카톡");
    hint(home(), "KAKAO", "/카톡");
    hint(home(), "검색 회식", "/검색 회식");
  });

  test("in a list suggests the command", () => {
    hint(kakaoList(), "뒤로", "/뒤로");
  });

  test("on the search results screen suggests the command", () => {
    const results = feed(type(home(), "/검색 회식"), {
      kind: "searchResults",
      scope: "all",
      query: "회식",
      messages: [],
      chats: [],
      failures: [],
    });
    hint(results, "카톡", "/카톡");
  });

  test("a chat titled with the word is still picked", () => {
    const named = chat("discord", "카톡", 0);
    expect(type(home([named]), "카톡").state.view).toEqual({
      kind: "chat",
      service: "discord",
      chat: named,
    });
  });

  test("inside a chat the word is sent", () => {
    expect(type(kakaoList(), "엄마", "카톡").effects).toEqual([
      { kind: "send", service: "kakao", chatId: mom.id, text: "카톡" },
    ]);
  });
});
