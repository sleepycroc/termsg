import { describe, expect, test } from "bun:test";
import { chat, effectOf, feed, only, type } from "./fixtures.test-support.ts";
import type { Step } from "./navigation.ts";
import { home, kakaoChats, mom, uniClass } from "./navigator.test-support.ts";
import type { Chat } from "./types.ts";

/** `/카톡 <name>` from home, then the KakaoTalk list arriving. */
function named(line: string, chats: readonly Chat[] = kakaoChats): Step {
  return feed(type(home(), line), { kind: "chatsLoaded", service: "kakao", chats });
}

describe("a chat name after a service word", () => {
  test("loads the service list and prints nothing until it arrives", () => {
    const loading = type(home(), "/카톡 엄마");
    expect(loading.output).toEqual([]);
    expect(effectOf(loading)).toEqual({ kind: "loadChats", service: "kakao" });
    expect(loading.state.view).toEqual({ kind: "list", service: "kakao" });
  });

  test("one match opens the chat directly: its header, no list", () => {
    const opened = named("/카톡 대학");
    expect(opened.state.view).toEqual({ kind: "chat", service: "kakao", chat: uniClass });
    expect(opened.output).toEqual([
      { kind: "header", view: { kind: "chat", service: "kakao", chat: uniClass } },
    ]);
    expect(effectOf(opened)).toMatchObject({ kind: "loadMessages", chatId: uniClass.id });
  });

  test("an exact title wins over a longer title containing it", () => {
    expect(named("/카톡 엄마").state.view).toMatchObject({ kind: "chat", chat: mom });
  });

  test("several matches print the candidates, and a number then picks one", () => {
    const ambiguous = named("/카톡 동기");
    expect(ambiguous.output.map((out) => out.kind)).toEqual(["header", "candidates"]);
    expect(only(ambiguous, "candidates")[0]?.entries.map((e) => e.chat.title)).toEqual([
      "대학동기방",
      "고등동기방",
    ]);
    expect(type(ambiguous, "2").state.view).toMatchObject({
      kind: "chat",
      chat: { title: "고등동기방" },
    });
  });

  test("no match prints the list and the no-match notice, and stays on the list", () => {
    const none = named("/카톡 없는방");
    expect(none.output.map((out) => out.kind)).toEqual(["header", "chatList", "notice"]);
    expect(only(none, "notice")[0]?.notice).toEqual({ code: "noMatch", query: "없는방" });
    expect(none.state.view).toEqual({ kind: "list", service: "kakao" });
    expect(type(none, "1").state.view).toMatchObject({ kind: "chat" });
  });

  test("an exact title beats reading the name as a list number", () => {
    const year = chat("kakao", "2024", 0, 10);
    expect(named("/카톡 2024", [...kakaoChats, year]).state.view).toMatchObject({ chat: year });
  });

  test("a number that is no title picks by list position, or prints the list when out of range", () => {
    expect(named("/카톡 1").state.view).toMatchObject({ kind: "chat", chat: mom });
    const out = named("/카톡 9");
    expect(out.output.map((o) => o.kind)).toEqual(["header", "chatList", "notice"]);
    expect(only(out, "notice")[0]?.notice).toEqual({ code: "badNumber", number: 9, max: 4 });
  });

  test("duplicate titles are told apart by the suffixed display title", () => {
    const first = chat("kakao", "단톡", 0, 30);
    const second = chat("kakao", "단톡 (2)", 0, 20);
    expect(named("/카톡 단톡 (2)", [first, second]).state.view).toMatchObject({ chat: second });
    expect(named("/카톡 단톡", [first, second]).state.view).toMatchObject({ chat: first });
  });

  test("the pending name is used once: a later list load just prints the list", () => {
    const none = named("/카톡 없는방");
    expect(none.state.pick).toBeUndefined();
    const plain = type(home(), "/카톡");
    expect(plain.state.pick).toBeUndefined();
  });
});
