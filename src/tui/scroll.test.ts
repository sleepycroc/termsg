import { describe, expect, test } from "bun:test";
import { NO_KEY } from "./line-editor.test-support.ts";
import { freshScroll, scrollBy, scrollDelta, unseenItems, visibleTop } from "./scroll.ts";

const chat = (items: number) => ({ rowCount: items, height: 5, items });

describe("scroll", () => {
  test("only the page keys scroll; the arrows are left to the input line", () => {
    expect(scrollDelta({ ...NO_KEY, pageUp: true }, 7)).toBe(-7);
    expect(scrollDelta({ ...NO_KEY, pageDown: true }, 7)).toBe(7);
    expect(scrollDelta({ ...NO_KEY, upArrow: true }, 7)).toBeUndefined();
    expect(scrollDelta({ ...NO_KEY, downArrow: true }, 7)).toBeUndefined();
  });

  test("a chat follows the newest rows as messages arrive", () => {
    const scroll = freshScroll(1, true);
    expect(visibleTop(scroll, chat(20))).toBe(15);
    expect(visibleTop(scroll, chat(21))).toBe(16);
  });

  test("scrolled up, new messages keep the view and count as unseen", () => {
    const up = scrollBy(freshScroll(1, true), -5, chat(20));
    expect(visibleTop(up, chat(22))).toBe(10);
    expect(unseenItems(up, 22)).toBe(2);
  });

  test("scrolling down to the end resumes following", () => {
    const up = scrollBy(freshScroll(1, true), -5, chat(20));
    expect(scrollBy(up, 5, chat(22)).follow).toBe(false);
    const back = scrollBy(up, 7, chat(22));
    expect(back.follow).toBe(true);
    expect(visibleTop(back, chat(23))).toBe(18);
    expect(unseenItems(back, 23)).toBe(0);
  });

  test("a list starts at the top and pages down to its last row", () => {
    const list = { rowCount: 30, height: 19, items: 0 };
    const scroll = freshScroll(1, false);
    expect(visibleTop(scroll, list)).toBe(0);
    expect(visibleTop(scrollBy(scroll, 19, list), list)).toBe(11);
  });
});
