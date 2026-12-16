import { describe, expect, test } from "bun:test";
import { FakeKakao } from "./fake-kakao.test-support.ts";
import { findFirst } from "./tree.ts";

describe("tree search", () => {
  test("stops after its node budget", () => {
    const kakao = new FakeKakao();
    const filler = Array.from({ length: 50 }, () => kakao.node({ role: "AXStaticText" }));
    const target = kakao.node({ role: "AXButton" });
    const root = kakao.node({ role: "AXWindow" }, [...filler, target]);
    const isButton = (node: { string(attribute: "AXRole"): string | undefined }) =>
      node.string("AXRole") === "AXButton";
    expect(findFirst(root, isButton, { budget: 10 })).toBeUndefined();
    expect(findFirst(root, isButton, { budget: 100 })).toBe(target);
  });
});
