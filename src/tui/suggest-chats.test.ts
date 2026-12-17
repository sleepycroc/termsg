import { describe, expect, test } from "bun:test";
import { chat, message } from "../core/fixtures.test-support.ts";
import type { Chat, ServiceId } from "../core/types.ts";
import {
  CHATS_FAILED,
  CHATS_LOADING,
  chatProvider,
  NO_CHAT,
  stubContext,
  suggestions,
  type ChatsView,
  type SuggestContext,
} from "./suggest.ts";

const mom = chat("kakao", "엄마", 2, 300);
const uni = chat("kakao", "대학동기방", 5, 420);
const boss = chat("kakao", "김팀장", 0, 120);
const quiet = chat("kakao", "조용한방", 0);

function contextWith(views: Partial<Record<ServiceId, ChatsView>>) {
  const requested: ServiceId[] = [];
  const context: SuggestContext = {
    ...stubContext(["kakao", "slack"]),
    knownChats: (service) => views[service] ?? { state: "unknown" },
    requestChats: (service) => {
      requested.push(service);
    },
  };
  return { context, requested };
}

const ready = (...chats: Chat[]): ChatsView => ({ state: "ready", chats });
const kakao = contextWith({ kakao: ready(boss, quiet, mom, uni) }).context;
const labels = (text: string, context = kakao) =>
  suggestions(text, context)?.items.map((item) => item.label);

describe("chat names after a service word", () => {
  test("/카톡 with a space lists every chat, newest first, chats without messages last", () => {
    expect(labels("/카톡 ")).toEqual(["대학동기방", "엄마", "김팀장", "조용한방"]);
  });

  test("the partial filters titles by substring; English words and case work too", () => {
    expect(labels("/카톡 엄")).toEqual(["엄마"]);
    expect(labels("/KAKAO 대학")).toEqual(["대학동기방"]);
    expect(labels("/kakaotalk 방")).toEqual(["대학동기방", "조용한방"]);
    const slack = contextWith({ slack: ready(chat("slack", "#General", 0, 1)) }).context;
    expect(labels("/슬랙 #gen", slack)).toEqual(["#General"]);
  });

  test("an item opens the chat with the Korean word: unread and preview muted after the title", () => {
    expect(suggestions("/kakao 엄", kakao)?.items).toEqual([
      { label: "엄마", description: "(2) · 엄마 마지막", value: "/카톡 엄마", runs: true },
    ]);
    expect(suggestions("/카톡 김", kakao)?.items[0]?.description).toBe("김팀장 마지막");
    expect(suggestions("/카톡 조용", kakao)?.items[0]?.description).toBe("");
  });

  test("a multi-line preview is one row", () => {
    const lines = { ...mom, lastMessage: message("kakao", mom.id, "밥\n먹었니", 300) };
    const context = contextWith({ kakao: ready(lines) }).context;
    expect(suggestions("/카톡 ", context)?.items[0]?.description).toBe("(2) · 밥 먹었니");
  });

  test("no match shows the no-chat row", () => {
    expect(suggestions("/카톡 없는방", kakao)).toEqual({ items: [], emptyText: NO_CHAT });
  });

  test("at most the list limit of items", () => {
    const many = Array.from({ length: 12 }, (_, n) => chat("kakao", `방${n}`, 0, n));
    const context = contextWith({ kakao: ready(...many) }).context;
    expect(labels("/카톡 방", context)).toHaveLength(8);
  });

  test("an unknown service is asked for and shows the loading row", () => {
    const { context, requested } = contextWith({});
    expect(suggestions("/슬랙 ", context)).toEqual({ items: [], emptyText: CHATS_LOADING });
    expect(requested).toEqual(["slack"]);
  });

  test("a loading or failed service shows its row and asks for nothing", () => {
    const { context, requested } = contextWith({
      kakao: { state: "loading" },
      slack: { state: "failed" },
    });
    expect(suggestions("/카톡 엄", context)?.emptyText).toBe(CHATS_LOADING);
    expect(suggestions("/슬랙 ", context)?.emptyText).toBe(CHATS_FAILED);
    expect(requested).toEqual([]);
  });

  test.each(["/카톡", "//카톡 엄", "/검색 엄", "/zz 엄", "카톡 엄"])(
    "%j is not a chat name",
    (text) => {
      expect(chatProvider(text, kakao)).toBeUndefined();
    },
  );
});
