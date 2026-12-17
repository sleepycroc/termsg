import { describe, expect, test } from "bun:test";
import { commandCatalogue, parseInput } from "./input.ts";
import type { ServiceId } from "./types.ts";

const SERVICE_ALIASES: readonly (readonly [string, ServiceId])[] = [
  ["/문자", "imessage"],
  ["/sms", "imessage"],
  ["/imessage", "imessage"],
  ["/슬랙", "slack"],
  ["/slack", "slack"],
  ["/메일", "mail"],
  ["/mail", "mail"],
  ["/email", "mail"],
  ["/디코", "discord"],
  ["/discord", "discord"],
  ["/카톡", "kakao"],
  ["/kakao", "kakao"],
  ["/kakaotalk", "kakao"],
  ["/인스타", "instagram"],
  ["/instagram", "instagram"],
  ["/ig", "instagram"],
];

describe("commandCatalogue", () => {
  test("lists the service words first, then the fixed commands", () => {
    expect(commandCatalogue().map(({ ko, takesArg }) => `${ko}:${takesArg}`)).toEqual([
      "문자:optional",
      "슬랙:optional",
      "메일:optional",
      "디코:optional",
      "카톡:optional",
      "인스타:optional",
      "검색:required",
      "이전:optional",
      "다음:optional",
      "뒤로:none",
      "홈:none",
      "연결:optional",
      "연결해제:required",
      "취소:none",
      "도움:none",
      "종료:none",
    ]);
  });

  test("every word of an entry parses as its command", () => {
    for (const { ko, aliases, takesArg } of commandCatalogue()) {
      const arg = takesArg === "required" ? " 슬랙" : "";
      const parsed = [ko, ...aliases].map((word) => parseInput(`/${word}${arg}`));
      expect(parsed.every((input) => input.kind === "command")).toBe(true);
      expect(new Set(parsed.map((input) => JSON.stringify(input))).size).toBe(1);
    }
  });
});

describe("parseInput", () => {
  test.each(SERVICE_ALIASES)("%s opens %s", (line, service) => {
    expect(parseInput(line)).toEqual({ kind: "command", command: { name: "service", service } });
  });

  test.each([
    ["/뒤로", "back"],
    ["/back", "back"],
    ["/홈", "home"],
    ["/home", "home"],
    ["/도움", "help"],
    ["/help", "help"],
    ["/종료", "quit"],
    ["/quit", "quit"],
  ] as const)("%s is the %s command", (line, name) => {
    expect(parseInput(line)).toEqual({ kind: "command", command: { name } });
  });

  test.each(["/검색", "/search"])("%s takes the rest of the line as the query", (word) => {
    expect(parseInput(`${word}  금요일 회식 `)).toEqual({
      kind: "command",
      command: { name: "search", query: "금요일 회식" },
    });
  });

  test("a search without a query is a typed problem", () => {
    expect(parseInput("/검색   ")).toEqual({ kind: "invalid", problem: { kind: "missingQuery" } });
  });

  test("an unknown command is a typed problem", () => {
    expect(parseInput("/라인 hi")).toEqual({
      kind: "invalid",
      problem: { kind: "unknownCommand", command: "라인" },
    });
  });

  test.each<readonly [string, ServiceId, string]>([
    ["/카톡 엄마", "kakao", "엄마"],
    ["/KAKAO  대학 동기 ", "kakao", "대학 동기"],
    ["/슬랙 #gen", "slack", "#gen"],
  ])("%j names the chat to open", (line, service, chat) => {
    expect(parseInput(line)).toEqual({
      kind: "command",
      command: { name: "service", service, chat },
    });
  });

  test("a service word with only spaces after it has no chat name", () => {
    const parsed = parseInput("/카톡   ");
    expect(parsed).toEqual({ kind: "command", command: { name: "service", service: "kakao" } });
    expect(parsed.kind === "command" && "chat" in parsed.command).toBe(false);
  });

  test("english command words match case-insensitively", () => {
    expect(parseInput("/Kakao")).toEqual({
      kind: "command",
      command: { name: "service", service: "kakao" },
    });
  });

  test("plain text is trimmed text", () => {
    expect(parseInput("  밥 먹었어 ")).toEqual({ kind: "text", text: "밥 먹었어" });
  });

  test("// escapes a message that starts with a slash", () => {
    expect(parseInput("//카톡 은 명령이 아니야")).toEqual({
      kind: "text",
      text: "/카톡 은 명령이 아니야",
    });
  });

  test("multi-line plain text stays one text input with its line breaks", () => {
    expect(parseInput("안녕\n잘 지내?\n")).toEqual({ kind: "text", text: "안녕\n잘 지내?" });
  });

  test.each(["/검색 회식\nx", "/카톡\n", " /종료\r\n엄마"])(
    "a command with a line break is a typed problem: %j",
    (line) => {
      expect(parseInput(line)).toEqual({
        kind: "invalid",
        problem: { kind: "multilineCommand" },
      });
    },
  );

  test("// text may span lines", () => {
    expect(parseInput("//a\nb")).toEqual({ kind: "text", text: "/a\nb" });
  });

  test.each([
    ["/이전", "older", undefined],
    ["/older", "older", undefined],
    ["/이전 3", "older", 3],
    ["/OLDER 100", "older", 100],
    ["/+", "older", undefined],
    ["/+3", "older", 3],
    ["/+ 4", "older", 4],
    ["/다음", "newer", undefined],
    ["/newer 1", "newer", 1],
    ["/다음 5", "newer", 5],
    ["/-", "newer", undefined],
    ["/-7", "newer", 7],
  ] as const)("%j pages %s by %p", (line, name, count) => {
    expect(parseInput(line)).toEqual({ kind: "command", command: { name, count } });
  });

  test.each(["/이전 0", "/이전 101", "/이전 abc", "/이전 3x", "/+3x", "/-0", "/+3 4", "/다음 -1"])(
    "%j is a bad count",
    (line) => {
      expect(parseInput(line)).toEqual({ kind: "invalid", problem: { kind: "badCount" } });
    },
  );

  test("a blank line is empty", () => {
    expect(parseInput("   ")).toEqual({ kind: "empty" });
  });
});
