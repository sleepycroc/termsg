import { describe, expect, test } from "bun:test";
import { chat, effectOf, feed, message, only, type } from "./fixtures.test-support.ts";
import { AdapterError } from "./errors.ts";
import { promptLabel } from "./labels.ts";
import { MESSAGE_PAGE_SIZE, type Step } from "./navigation.ts";
import { start } from "./navigator.ts";
import type { Chat } from "./types.ts";

const mom = chat("kakao", "엄마", 2, 300);
const momFriend = chat("kakao", "엄마친구", 0, 100);
const uniClass = chat("kakao", "대학동기방", 5, 200);
const highClass = chat("kakao", "고등동기방", 0, 50);
const general = chat("slack", "#general", 3, 400);
const dad = chat("imessage", "아빠", 0, 250);
const quiet = chat("discord", "조용한방", 0);
const kakaoChats = [highClass, mom, uniClass, momFriend];

function home(chats: readonly Chat[] = [quiet, mom, general, dad]): Step {
  return feed(start(), { kind: "homeLoaded", chats, failures: [] });
}

function kakaoList(): Step {
  return feed(type(home(), "/카톡"), { kind: "chatsLoaded", service: "kakao", chats: kakaoChats });
}

function titles(step: Step): readonly string[] {
  return only(step, "chatList").flatMap((list) => list.entries.map((entry) => entry.chat.title));
}

describe("home timeline", () => {
  test("startup loads the home timeline", () => {
    const step = start();
    expect(step.effects).toEqual([{ kind: "loadHome" }]);
    expect(step.state.view).toEqual({ kind: "home" });
  });

  test("merges every service newest first, chats without messages last", () => {
    const step = home();
    expect(titles(step)).toEqual(["#general", "엄마", "아빠", "조용한방"]);
    expect(only(step, "chatList")[0]?.showService).toBe(true);
    expect(only(step, "chatList")[0]?.entries.map((e) => e.number)).toEqual([1, 2, 3, 4]);
  });

  test("a number picks across services", () => {
    const step = type(home(), "1");
    expect(step.state.view).toEqual({ kind: "chat", service: "slack", chat: general });
    expect(effectOf(step)).toEqual({
      kind: "loadMessages",
      service: "slack",
      chatId: general.id,
      limit: MESSAGE_PAGE_SIZE,
    });
  });

  test("a name picks across services", () => {
    expect(type(home(), "아빠").state.view).toEqual({
      kind: "chat",
      service: "imessage",
      chat: dad,
    });
  });

  test("/홈 reloads the timeline from anywhere", () => {
    const step = type(home(), "1", "/홈");
    expect(step.state.view).toEqual({ kind: "home" });
    expect(step.effects).toEqual([{ kind: "loadHome" }]);
  });

  test("a load failure is reported next to the chats that loaded", () => {
    const failure = { service: "mail", kind: "auth", message: "expired" } as const;
    const step = feed(start(), { kind: "homeLoaded", chats: [mom], failures: [failure] });
    expect(titles(step)).toEqual(["엄마"]);
    expect(only(step, "error")).toEqual([{ kind: "error", failure }]);
  });
});

describe("navigation", () => {
  test("home -> list -> chat -> back -> back", () => {
    const list = type(home(), "/kakao");
    expect(list.state.view).toEqual({ kind: "list", service: "kakao" });
    expect(list.effects).toEqual([{ kind: "loadChats", service: "kakao" }]);

    const loaded = feed(list, { kind: "chatsLoaded", service: "kakao", chats: kakaoChats });
    expect(titles(loaded)).toEqual(["엄마", "대학동기방", "엄마친구", "고등동기방"]);
    expect(only(loaded, "chatList")[0]?.showService).toBe(false);

    const opened = type(loaded, "2");
    expect(opened.state.view).toEqual({ kind: "chat", service: "kakao", chat: uniClass });

    const backToList = type(opened, "/뒤로");
    expect(backToList.state.view).toEqual({ kind: "list", service: "kakao" });
    expect(backToList.effects).toEqual([{ kind: "loadChats", service: "kakao" }]);

    const backHome = type(backToList, "/back");
    expect(backHome.state.view).toEqual({ kind: "home" });
    expect(backHome.effects).toEqual([{ kind: "loadHome" }]);

    expect(only(type(backHome, "/뒤로"), "notice")[0]?.notice).toEqual({ code: "alreadyHome" });
  });

  test("an exact name wins over a substring", () => {
    expect(type(kakaoList(), "엄마").state.view).toMatchObject({ chat: mom });
  });

  test("a unique substring picks", () => {
    expect(type(kakaoList(), "대학").state.view).toMatchObject({ chat: uniClass });
  });

  test("an ambiguous name lists candidates and the next number picks one", () => {
    const ambiguous = type(kakaoList(), "동기");
    expect(ambiguous.state.view.kind).toBe("list");
    const [candidates] = only(ambiguous, "candidates");
    expect(candidates?.entries.map((e) => [e.number, e.chat.title])).toEqual([
      [1, "대학동기방"],
      [2, "고등동기방"],
    ]);
    expect(type(ambiguous, "2").state.view).toMatchObject({ chat: highClass });
  });

  test("no match and a bad number are notices, not transitions", () => {
    const list = kakaoList();
    const none = type(list, "회사");
    expect(none.state.view.kind).toBe("list");
    expect(only(none, "notice")[0]?.notice).toEqual({ code: "noMatch", query: "회사" });
    expect(only(type(list, "9"), "notice")[0]?.notice).toEqual({
      code: "badNumber",
      number: 9,
      max: 4,
    });
  });

  test("a result for a screen the user already left is ignored", () => {
    const step = feed(home(), { kind: "chatsLoaded", service: "kakao", chats: kakaoChats });
    expect(step.output).toEqual([]);
    expect(step.state.chats.map((c) => c.title)).toEqual(["#general", "엄마", "아빠", "조용한방"]);
  });
});

describe("chat", () => {
  const inChat = () =>
    feed(type(home(), "엄마"), {
      kind: "messagesLoaded",
      service: "kakao",
      chatId: mom.id,
      messages: [message("kakao", mom.id, "밥 먹었니", 300)],
    });

  test("shows the loaded messages", () => {
    expect(only(inChat(), "message").map((m) => m.message.text)).toEqual(["밥 먹었니"]);
  });

  test("plain text sends, and the echo of the sent message prints once", () => {
    const sending = type(inChat(), "응 먹었어");
    expect(sending.effects).toEqual([
      { kind: "send", service: "kakao", chatId: mom.id, text: "응 먹었어" },
    ]);
    const sent = message("kakao", mom.id, "응 먹었어", 301, true);
    const shown = feed(sending, { kind: "sent", message: sent });
    expect(only(shown, "message")).toEqual([{ kind: "message", message: sent }]);
    const echoed = feed(shown, {
      kind: "incoming",
      service: "kakao",
      event: { type: "message", message: sent },
    });
    expect(echoed.output).toEqual([]);
  });

  test("a message for another chat is a notification and bumps its unread count", () => {
    const list = kakaoList();
    const other = message("kakao", uniClass.id, "다들 와?", 500);
    const step = feed(list, {
      kind: "incoming",
      service: "kakao",
      event: { type: "message", message: other },
    });
    expect(only(step, "notification")).toEqual([
      { kind: "notification", message: other, chatTitle: "대학동기방" },
    ]);
    expect(step.state.chats.find((c) => c.id === uniClass.id)).toMatchObject({
      unread: 6,
      lastMessage: other,
    });
  });

  test("an adapter error event is reported with its kind", () => {
    const step = feed(home(), {
      kind: "incoming",
      service: "discord",
      event: { type: "error", error: new AdapterError("rate_limited", "slow down") },
    });
    expect(only(step, "error")[0]?.failure).toEqual({
      service: "discord",
      kind: "rate_limited",
      message: "slow down",
    });
  });
});

describe("search", () => {
  const hitOld = message("kakao", uniClass.id, "금요일 회식", 200);
  const hitNew = message("mail", "mail:인사팀", "회식 장소", 600);

  test("at home searches every service; a result number opens its chat", () => {
    const searching = type(home(), "/검색 회식");
    expect(searching.effects).toEqual([{ kind: "search", scope: "all", query: "회식" }]);
    const shown = feed(searching, {
      kind: "searchResults",
      scope: "all",
      query: "회식",
      messages: [hitOld, hitNew],
      chats: [uniClass],
      failures: [],
    });
    const [results] = only(shown, "results");
    expect(results?.entries.map((e) => [e.number, e.chat.title, e.message.text])).toEqual([
      [1, "mail:인사팀", "회식 장소"],
      [2, "대학동기방", "금요일 회식"],
    ]);
    expect(only(type(shown, "회식"), "notice")[0]?.notice).toEqual({ code: "pickByNumber" });
    expect(type(shown, "2").state.view).toEqual({ kind: "chat", service: "kakao", chat: uniClass });
  });

  test("in a list searches that service and back returns to the list", () => {
    const searching = type(kakaoList(), "/search 회식");
    expect(searching.effects).toEqual([{ kind: "search", scope: "kakao", query: "회식" }]);
    expect(type(searching, "/뒤로").state.view).toEqual({ kind: "list", service: "kakao" });
  });

  test("no hits is a notice", () => {
    const step = feed(type(home(), "/검색 없음"), {
      kind: "searchResults",
      scope: "all",
      query: "없음",
      messages: [],
      chats: [],
      failures: [],
    });
    expect(only(step, "notice")[0]?.notice).toEqual({ code: "noResults", query: "없음" });
  });
});

describe("commands", () => {
  test("help, quit, unknown and missing query", () => {
    expect(only(type(home(), "/도움"), "help")[0]?.entries.length).toBeGreaterThan(0);
    expect(type(home(), "/종료").quit).toBe(true);
    expect(only(type(home(), "/라인"), "notice")[0]?.notice).toEqual({
      code: "unknownCommand",
      command: "라인",
    });
    expect(only(type(home(), "/검색"), "notice")[0]?.notice).toEqual({ code: "missingQuery" });
  });
});

describe("prompt label", () => {
  test("follows the screen", () => {
    expect(promptLabel(home().state.view)).toBe(">");
    expect(promptLabel(kakaoList().state.view)).toBe("[카톡] >");
    expect(promptLabel(type(kakaoList(), "엄마").state.view)).toBe("[카톡 → 엄마] >");
    expect(promptLabel(type(kakaoList(), "/검색 회식").state.view)).toBe("[카톡 검색: 회식] >");
    expect(promptLabel(type(home(), "/검색 회식").state.view)).toBe("[검색: 회식] >");
  });
});
