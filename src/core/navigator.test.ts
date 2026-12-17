import { describe, expect, test } from "bun:test";
import { effectOf, feed, message, only, type } from "./fixtures.test-support.ts";
import { AdapterError } from "./errors.ts";
import { DEFAULT_PAGE_SIZE, type Step } from "./navigation.ts";
import { start } from "./navigator.ts";
import {
  dad,
  general,
  highClass,
  home,
  kakaoChats,
  kakaoList,
  mom,
  titles,
  uniClass,
} from "./navigator.test-support.ts";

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
      limit: DEFAULT_PAGE_SIZE,
    });
    expect(DEFAULT_PAGE_SIZE).toBe(10);
  });

  test("the start's page size opens chats and survives every screen change", () => {
    const sized = feed(start({ pageSize: 3 }), { kind: "homeLoaded", chats: [mom], failures: [] });
    const limitOf = (step: Step) => {
      const effect = effectOf(step);
      return effect?.kind === "loadMessages" ? effect.limit : undefined;
    };
    expect(limitOf(type(sized, "1"))).toBe(3);
    const named = feed(type(sized, "/홈", "/카톡 엄마"), {
      kind: "chatsLoaded",
      service: "kakao",
      chats: kakaoChats,
    });
    expect(limitOf(named)).toBe(3);
  });

  test("/이전 and /다음 outside a chat only print that they need one", () => {
    for (const line of ["/이전", "/-2"]) {
      const step = type(home(), line);
      expect(step.effects).toEqual([]);
      expect(only(step, "notice")[0]?.notice).toEqual({ code: "chatOnly" });
    }
  });

  test("a bad count is a notice", () => {
    expect(only(type(home(), "/이전 101"), "notice")[0]?.notice).toEqual({ code: "badCount" });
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

  test("an opened chat no longer shows its unread count after /뒤로", () => {
    const unreadOf = (step: Step) =>
      only(step, "chatList")[0]?.entries.find((entry) => entry.chat.id === mom.id)?.chat.unread;
    const back = type(kakaoList(), "엄마", "/뒤로");
    const reloaded = feed(back, { kind: "chatsLoaded", service: "kakao", chats: kakaoChats });
    expect(unreadOf(reloaded)).toBe(0);

    const newer = kakaoChats.map((c) => (c.id === mom.id ? { ...c, unread: 3 } : c));
    expect(unreadOf(feed(reloaded, { kind: "chatsLoaded", service: "kakao", chats: newer }))).toBe(
      1,
    );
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

  test("shows the loaded messages as one block under the header", () => {
    const [block] = only(inChat(), "block");
    expect(block?.title).toBeUndefined();
    expect(block?.messages.map((m) => m.text)).toEqual(["밥 먹었니"]);
  });

  test("plain text sends, and the sent message prints once, in its block", () => {
    const sending = type(inChat(), "응 먹었어");
    expect(sending.effects).toEqual([
      { kind: "send", service: "kakao", chatId: mom.id, text: "응 먹었어" },
    ]);
    const sent = message("kakao", mom.id, "응 먹었어", 301, true);
    const shown = feed(sending, { kind: "sent", message: sent });
    expect(only(shown, "block")[0]?.messages.map((m) => m.text)).toEqual([
      "밥 먹었니",
      "응 먹었어",
    ]);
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
