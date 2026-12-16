import { describe, expect, test } from "bun:test";
import { feed, message, only, type } from "./fixtures.test-support.ts";
import { promptLabel } from "./labels.ts";
import { home, kakaoList, uniClass } from "./navigator.test-support.ts";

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
