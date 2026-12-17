import { describe, expect, test } from "bun:test";
import { parseInput } from "./input.ts";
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

  test("a blank line is empty", () => {
    expect(parseInput("   ")).toEqual({ kind: "empty" });
  });
});
