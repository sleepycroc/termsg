import { describe, expect, test } from "bun:test";
import { ME, fixture } from "./fakes.test-support.ts";
import { parseMail } from "./parse.ts";

describe("parseMail with .eml fixtures", () => {
  test("decodes encoded words and base64, prefers the plain part and trims the Korean quote", async () => {
    const entry = await parseMail(await fixture("inbox-alice-2.eml", "inbox", 3, false), ME);
    expect(entry).toMatchObject({
      key: "<a2@example.com>",
      subject: "점심 확정",
      text: "점심 확정\n좋아요, 금요일 정오에 봐요!",
      fromMe: false,
      seen: false,
      counterpart: { address: "alice@example.com", name: "앨리스" },
      references: ["<a1@example.com>", "<m1@example.com>"],
    });
  });

  test("converts an HTML-only body to text", async () => {
    const entry = await parseMail(await fixture("inbox-bob-html.eml", "inbox", 2, false), ME);
    expect(entry?.text).toStartWith("Invoice ready\nYour invoice is ready.");
    expect(entry?.text).toContain("Bob");
    expect(entry?.text).not.toMatch(/<\/?[a-z]+>/);
  });

  test("a sent mail belongs to its recipient and drops a two-line attribution quote", async () => {
    const entry = await parseMail(await fixture("sent-alice-1.eml", "sent", 2), ME);
    expect(entry).toMatchObject({
      fromMe: true,
      counterpart: { address: "alice@example.com", name: "Alice Kim" },
      text: "Re: Lunch on Friday?\nSure, noon works.",
      sentAt: new Date("2026-12-14T01:00:00Z"),
    });
  });

  test("mail in Sent is mine even when it went out from an alias address", async () => {
    const entry = await parseMail(
      await fixture("sent-alice-1.eml", "sent", 2),
      "alias@example.com",
    );
    expect(entry).toMatchObject({ fromMe: true, counterpart: { address: "alice@example.com" } });
  });

  test("received mail without a From address belongs to no chat", async () => {
    expect(await parseMail(await fixture("inbox-no-from.eml", "inbox", 4), ME)).toBeUndefined();
  });
});
