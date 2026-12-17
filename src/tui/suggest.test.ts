import { describe, expect, test } from "bun:test";
import {
  commandProvider,
  matchCommands,
  NO_MATCH,
  PROVIDERS,
  stubContext,
  suggestFrom,
  suggestions,
  type SuggestContext,
  type SuggestionProvider,
  type SuggestionView,
} from "./suggest.ts";

const context = stubContext(["kakao", "slack"]);
const labels = (view: SuggestionView | undefined) => view?.items.map((item) => item.label);
const firstWords = (typed: string) => matchCommands(typed).map((entry) => entry.ko);

describe("the command provider", () => {
  test("/ lists every command in catalogue order, each with its description and aliases", () => {
    const view = suggestions("/", context);
    expect(labels(view)).toEqual([
      "/문자",
      "/슬랙",
      "/메일",
      "/디코",
      "/카톡",
      "/인스타",
      "/검색",
      "/이전",
      "/다음",
      "/뒤로",
      "/홈",
      "/연결",
      "/연결해제",
      "/취소",
      "/도움",
      "/종료",
    ]);
    expect(view?.items[4]).toEqual({
      label: "/카톡",
      description: "카톡 대화 목록 · kakao, kakaotalk",
      value: "/카톡 ",
      runs: true,
    });
  });

  test("ㅋ prefix-matches 카톡 after NFKD, and is inside 디코 (코 starts with ᄏ too)", () => {
    expect(firstWords("ㅋ")).toEqual(["카톡", "디코"]);
  });

  test("이 lists /이전, which runs on Enter with the default count", () => {
    const items = suggestions("/이", context)?.items ?? [];
    expect(items.map((item) => item.label)).toEqual(["/인스타", "/이전", "/메일"]);
    expect(items[1]).toEqual({
      label: "/이전",
      description: "더 예전 대화 보기 (/+개수) · older",
      value: "/이전 ",
      runs: true,
    });
  });

  test("카 prefix-matches 카톡 only", () => {
    expect(firstWords("카")).toEqual(["카톡"]);
  });

  test("an English alias matches case-insensitively", () => {
    expect(firstWords("KA")).toEqual(["카톡"]);
  });

  test("prefix matches come before substring matches", () => {
    // `s` starts sms, slack and search, and is inside discord, instagram and disconnect.
    expect(firstWords("s")).toEqual(["문자", "슬랙", "검색", "디코", "인스타", "연결해제"]);
  });

  test("no match is an empty view with the no-match row", () => {
    expect(suggestions("/zz", context)).toEqual({ items: [], emptyText: NO_MATCH });
  });

  test("a command word that takes an argument does not run on Enter", () => {
    const search = suggestions("/검", context)?.items[0];
    expect(search).toMatchObject({ label: "/검색", value: "/검색 ", runs: false });
  });

  test("after a known word and a space the view is its usage hint", () => {
    expect(suggestions("/검색 ", context)).toEqual({
      items: [],
      emptyText: "/검색 <검색어> — 메시지 검색",
    });
    expect(commandProvider("/KAKAO x", context)?.emptyText).toBe("/카톡 — 카톡 대화 목록");
  });

  test.each(["", "안녕", "//카톡", "/zz x", "/ x"])("%j gets no view", (text) => {
    expect(commandProvider(text, context)).toBeUndefined();
  });
});

describe("the provider contract", () => {
  const view = (emptyText: string): SuggestionView => ({ items: [], emptyText });
  const always =
    (emptyText: string): SuggestionProvider =>
    () =>
      view(emptyText);
  const never: SuggestionProvider = () => undefined;

  test("the first provider with a view wins", () => {
    expect(suggestFrom([never, always("a"), always("b")])("x", context)).toEqual(view("a"));
  });

  test("no provider with a view means no list", () => {
    expect(suggestFrom([never, never])("x", context)).toBeUndefined();
  });

  test("providers get the text and the context, in order", () => {
    const seen: string[] = [];
    const record =
      (name: string): SuggestionProvider =>
      (text, given) => {
        seen.push(`${name}:${text}:${given === context}`);
        return undefined;
      };
    suggestFrom([record("first"), record("second")])("/k", context);
    expect(seen).toEqual(["first:/k:true", "second:/k:true"]);
  });

  test("the command provider is last, after the three placeholder slots", () => {
    expect(PROVIDERS).toHaveLength(4);
    expect(PROVIDERS.at(-1)).toBe(commandProvider);
    expect(PROVIDERS.slice(0, 3).map((provider) => provider("/", context))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  test("the stub context knows no chats, no flow, and the adapters' services as connected", () => {
    const stub: SuggestContext = stubContext(["kakao"]);
    expect(stub.knownChats("kakao")).toEqual({ state: "unknown" });
    expect(stub.flowChoices()).toBeUndefined();
    expect(stub.services()).toEqual([
      { service: "kakao", state: { kind: "connected", account: "" } },
    ]);
  });
});
