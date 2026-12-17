import { describe, expect, test } from "bun:test";
import { effectOf, feed, message, only, type } from "./fixtures.test-support.ts";
import type { NavigatorInput, Step } from "./navigation.ts";
import { general, home, mom } from "./navigator.test-support.ts";
import type { Message } from "./types.ts";

const history = (count: number, from = 1): Message[] =>
  Array.from({ length: count }, (_, index) =>
    message("kakao", mom.id, `m${from + index}`, from + index),
  );

const loaded = (messages: readonly Message[], before?: Message): NavigatorInput =>
  before === undefined
    ? { kind: "messagesLoaded", service: "kakao", chatId: mom.id, messages }
    : { kind: "messagesLoaded", service: "kakao", chatId: mom.id, messages, before: before.id };

const latestTen = history(10, 11);
const opened = (): Step => feed(type(home(), "엄마"), loaded(latestTen));
const oldestShown = message("kakao", mom.id, "m11", 11);
const notices = (step: Step) => only(step, "notice").map((out) => out.notice);

describe("/이전", () => {
  test("fetches the page before the oldest cached message", () => {
    expect(effectOf(type(opened(), "/이전 4"))).toEqual({
      kind: "loadMessages",
      service: "kakao",
      chatId: mom.id,
      limit: 4,
      before: oldestShown.id,
    });
  });

  test("a second /이전 while the fetch is pending prints a notice and is not queued", () => {
    const second = type(opened(), "/이전", "/이전");
    expect(second.effects).toEqual([]);
    expect(notices(second)).toEqual([{ code: "loadingOlder" }]);
  });

  test("a result for another fetch or another chat is ignored", () => {
    const pending = type(opened(), "/이전");
    const stale = feed(pending, loaded(history(3), history(1, 5)[0]));
    expect(stale.output).toEqual([]);
    expect(stale.state.cache.olderPending).toEqual(pending.state.cache.olderPending);
  });

  test("a failed fetch prints its error and frees /이전", () => {
    const pending = type(opened(), "/이전");
    const effect = effectOf(pending);
    if (effect === undefined) throw new Error("expected a fetch");
    const failure = { service: "kakao", kind: "network", message: "offline" } as const;
    const failed = feed(pending, { kind: "effectFailed", effect, failure });
    expect(only(failed, "error")).toEqual([{ kind: "error", failure }]);
    expect(effectOf(type(failed, "/이전"))).toEqual(effect);
  });

  test("an empty chat has nothing older and nothing newer, with no fetch", () => {
    const empty = feed(type(home(), "엄마"), loaded([]));
    const older = type(empty, "/이전");
    expect(older.effects).toEqual([]);
    expect(notices(older)).toEqual([{ code: "noOlder", kakao: true }]);
    expect(notices(type(empty, "/다음"))).toEqual([{ code: "newest" }]);
  });

  test("the KakaoTalk hint is only for KakaoTalk", () => {
    const slack = feed(type(home(), "#general"), {
      kind: "messagesLoaded",
      service: "slack",
      chatId: general.id,
      messages: [],
    });
    expect(notices(type(slack, "/이전"))).toEqual([{ code: "noOlder", kakao: false }]);
  });

  test("a short fetch prints what exists; only an empty one ends history", () => {
    const short = feed(type(opened(), "/이전"), loaded(history(2, 9), oldestShown));
    expect(only(short, "block")[0]?.messages.map((m) => m.text)).toEqual(["m9", "m10"]);
    expect(short.state.cache.exhausted).toBe(false);
    const [nine] = history(1, 9);
    const end = feed(type(short, "/이전"), loaded([], nine));
    expect(notices(end)).toEqual([{ code: "noOlder", kakao: true }]);
    expect(effectOf(type(end, "/이전"))).toBeUndefined();
  });
});

describe("/다음", () => {
  test("at the latest block prints the messages that arrived after it", () => {
    const arrived = feed(opened(), {
      kind: "incoming",
      service: "kakao",
      event: { type: "message", message: message("kakao", mom.id, "m21", 21) },
    });
    const [block] = only(type(arrived, "/다음"), "block");
    expect(block?.title?.older).toBeUndefined();
    expect(block?.messages.map((m) => m.text)).toEqual(["m21"]);
    expect(notices(type(arrived, "/다음", "/다음"))).toEqual([{ code: "newest" }]);
  });
});
