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
});
