import { describe, expect, test } from "bun:test";
import { chat, message } from "../core/fixtures.test-support.ts";
import { outputLines } from "./lines.ts";

const mom = chat("kakao", "엄마", 0);
const late = (text: string, minute: number) => message("kakao", mom.id, text, minute);

describe("a conversation block", () => {
  test("an empty chat prints one dim line", () => {
    expect(
      outputLines({ kind: "block", title: undefined, messages: [], failed: undefined }),
    ).toEqual([{ tone: "dim", text: "대화가 없어요." }]);
  });

  test("an older page is titled with its range, then its messages", () => {
    const lines = outputLines({
      kind: "block",
      title: { service: "kakao", chat: mom, older: { from: 11, to: 12 } },
      messages: [late("가", 1), late("나", 2)],
      failed: undefined,
    });
    expect(lines.map((line) => line.tone)).toEqual(["bold", "plain", "plain"]);
    expect(lines[0]?.text).toBe("카톡 · 엄마 · 이전 11–12");
    expect(lines.slice(1).map((line) => line.text.split("  ").at(-1))).toEqual(["가", "나"]);
  });

  test("a failed send is the last row, in the error tone", () => {
    const lines = outputLines({
      kind: "block",
      title: { service: "kakao", chat: mom, older: undefined },
      messages: [],
      failed: "안녕",
    });
    expect(lines).toEqual([
      { tone: "bold", text: "카톡 · 엄마" },
      { tone: "error", text: "나  전송 실패  안녕" },
    ]);
  });
});
