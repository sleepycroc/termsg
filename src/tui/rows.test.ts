import { describe, expect, test } from "bun:test";
import { entryRows, type Row } from "./rows.ts";

const texts = (rows: readonly Row[]) => rows.map((row) => row.spans.map((s) => s.text).join(""));

describe("entryRows", () => {
  test("an output line wraps at the spaces between words, not inside one", () => {
    const rows = entryRows(
      {
        id: 1,
        kind: "output",
        lines: [{ tone: "plain", text: "엄마 09:00  오늘 회식 장소는 강남역 근처예요" }],
      },
      20,
    );
    expect(texts(rows)).toEqual(["", "엄마 09:00  오늘", "회식 장소는 강남역", "근처예요"]);
  });

  test("a user block wraps English at spaces inside its one-column padding", () => {
    const rows = entryRows({ id: 1, kind: "user", text: "please review the deploy notes" }, 12);
    expect(texts(rows).slice(2, -1)).toEqual([" please", " review the", " deploy", " notes"]);
  });

  test("a user block starts a row at each line break and keeps an empty line inside its background", () => {
    const rows = entryRows({ id: 1, kind: "user", text: "안녕\n\nplease review it" }, 12);
    expect(texts(rows).slice(2, -1)).toEqual([" 안녕", " ", " please", " review it"]);
    expect(rows.slice(1).every((row) => row.background !== undefined)).toBe(true);
  });

  test("an output line with line breaks takes one row per line", () => {
    const rows = entryRows(
      { id: 1, kind: "output", lines: [{ tone: "plain", text: "엄마 09:00  첫 줄\r\n둘째 줄" }] },
      40,
    );
    expect(texts(rows)).toEqual(["", "엄마 09:00  첫 줄", "둘째 줄"]);
  });
});
