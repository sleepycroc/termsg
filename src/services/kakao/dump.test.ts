import { describe, expect, test } from "bun:test";
import { dumpTree } from "./dump.ts";
import { FakeKakao } from "./fake-kakao.test-support.ts";

describe("AX tree dump", () => {
  test("keeps the structure but leaves out message and composer text", () => {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마", [kakao.bubbleRow({ side: "mine", text: "비밀 이야기" })]);
    room.composer.strings.set("AXValue", "쓰던 말");
    const lines = dumpTree([room.window]);
    expect(lines[0]).toStartWith('AXWindow title="엄마" frame=100,50,400,600');
    expect(lines).toContain("          AXTextArea frame=330,0,150,30");
    expect(lines).toContain('  AXTextArea description="메시지 입력"');
    expect(lines.join("\n")).not.toMatch(/비밀|쓰던/);
  });

  test("shortens static text values", () => {
    const kakao = new FakeKakao();
    const lines = dumpTree([kakao.node({ role: "AXStaticText", value: "가".repeat(30) })]);
    expect(lines).toEqual([`AXStaticText value="${"가".repeat(12)}…"`]);
  });

  test("stops at the node budget and says so", () => {
    const kakao = new FakeKakao();
    const lines = dumpTree([kakao.main], 3);
    expect(lines).toHaveLength(4);
    expect(lines.at(-1)).toBe("… stopped after 3 nodes");
  });
});
