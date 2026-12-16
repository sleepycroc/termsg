import { describe, expect, test } from "bun:test";
import { dumpTree } from "./dump.ts";
import { FakeKakao } from "./fake-kakao.test-support.ts";

describe("AX tree dump", () => {
  test("indents children and shortens long values", () => {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마", [
      kakao.bubbleRow({ side: "mine", text: "가".repeat(60) }),
    ]);
    const lines = dumpTree([room.window]);
    expect(lines[0]).toStartWith('AXWindow title="엄마" frame=100,50,400,600');
    expect(lines).toContain(`          AXTextArea value="${"가".repeat(40)}…" frame=330,0,150,30`);
  });

  test("stops at the node budget and says so", () => {
    const kakao = new FakeKakao();
    const lines = dumpTree([kakao.main], 3);
    expect(lines).toHaveLength(4);
    expect(lines.at(-1)).toBe("… stopped after 3 nodes");
  });
});
