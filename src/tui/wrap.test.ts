import { describe, expect, test } from "bun:test";
import { wrapWords } from "./wrap.ts";

describe("wrapWords", () => {
  test("breaks at the last space that fits and drops it", () => {
    expect(wrapWords("엄마 09:00  밥 먹었니", 12)).toEqual(["엄마 09:00", "밥 먹었니"]);
  });

  test("hard-wraps a word wider than the row by display width", () => {
    expect(wrapWords("가나다라마바 끝", 6)).toEqual(["가나다", "라마바", "끝"]);
  });

  test("keeps a line that fits as it is", () => {
    expect(wrapWords("1. 엄마 · 안녕", 40)).toEqual(["1. 엄마 · 안녕"]);
  });
});
