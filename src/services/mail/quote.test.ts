import { describe, expect, test } from "bun:test";
import { trimQuotedReply } from "./quote.ts";

describe("trimQuotedReply", () => {
  test.each([
    ["Gmail attribution", "See you.\n\nOn Mon, Dec 14, 2026 at 9:00 AM Al <a@x.com> wrote:\n> hi"],
    [
      "wrapped attribution",
      "See you.\n\nOn Mon, Dec 14, 2026 at 9:00 AM Al <a@x.com>\nwrote:\n> hi",
    ],
    [
      "Korean attribution",
      "See you.\n\n2026년 12월 14일 (월) 오전 9:00, Al <a@x.com>님이 작성:\n> hi",
    ],
    ["Outlook separator", "See you.\r\n\r\n-----Original Message-----\r\nFrom: Al"],
    ["bare quote lines", "See you.\n> hi\n> there"],
  ])("cuts the quoted part after %s", (_name, text) => {
    expect(trimQuotedReply(text)).toBe("See you.");
  });

  test("keeps a body without a quote, including a line that merely starts with On", () => {
    const text = "On second thought, Friday is better.\nThanks!";
    expect(trimQuotedReply(text)).toBe(text);
  });
});
