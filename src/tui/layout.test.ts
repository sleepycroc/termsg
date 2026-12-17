import { describe, expect, test } from "bun:test";
import { bottomBorder, footerLines, inputLayout, topBorder } from "./layout.ts";
import { emptyEditor, insert, moveTo } from "./line-editor.ts";

const SYLLABLES = "가나다라마바사아자차카타파하";
const korean = (count: number) =>
  Array.from({ length: count }, (_, index) => SYLLABLES[index % SYLLABLES.length]).join("");

describe("inputLayout", () => {
  test("an empty line is one row with the cursor after the prompt and its space", () => {
    expect(inputLayout(">", emptyEditor, 79, 5)).toEqual({
      rows: [{ prompt: ">", text: " " }],
      cursor: { x: 2, y: 0 },
      above: 0,
      below: 0,
    });
  });

  test("wraps Korean by display width, indents the next row under the text and puts the cursor there", () => {
    const layout = inputLayout(">", insert(emptyEditor, korean(20)), 39, 5);
    expect(layout.rows).toEqual([
      { prompt: ">", text: ` ${korean(18)}` },
      { prompt: "", text: `  ${korean(20).slice(18)}` },
    ]);
    expect(layout.cursor).toEqual({ x: 6, y: 1 });
  });

  test("past maxRows rows it shows the rows holding the cursor and counts the hidden ones", () => {
    // 18 syllables on the first row and on each indented row: 12 rows in all.
    const long = insert(emptyEditor, korean(200));
    const atEnd = inputLayout(">", long, 39, 5);
    expect(atEnd.rows).toHaveLength(5);
    expect({ above: atEnd.above, below: atEnd.below, y: atEnd.cursor.y }).toEqual({
      above: 7,
      below: 0,
      y: 4,
    });
    const atStart = inputLayout(">", moveTo(long, 0), 39, 5);
    expect(atStart.rows[0]?.prompt).toBe(">");
    expect({ above: atStart.above, below: atStart.below }).toEqual({ above: 0, below: 7 });
  });

  test("a prompt wider than a row keeps its bold part on every row it spans", () => {
    expect(inputLayout("[카톡] >", insert(emptyEditor, "안녕"), 4, 5).rows).toEqual([
      { prompt: "[카", text: "" },
      { prompt: "톡] ", text: "" },
      { prompt: ">", text: " 안" },
      { prompt: "", text: "녕" },
    ]);
  });
});

describe("hanging indent", () => {
  const prompt = "[카톡 → 엄마] >";
  const indent = " ".repeat(Bun.stringWidth(`${prompt} `));

  test("rows after a line break and wrapped Hangul rows start under the first character of the text", () => {
    const layout = inputLayout(prompt, insert(emptyEditor, `안녕\n${korean(40)}`), 79, 10);
    // 63 columns are left after the indent, so 31 syllables fit on a row.
    expect(layout.rows).toEqual([
      { prompt, text: " 안녕" },
      { prompt: "", text: indent + korean(31) },
      { prompt: "", text: indent + korean(40).slice(31) },
    ]);
    expect(layout.cursor).toEqual({ x: indent.length + 18, y: 2 });
  });

  test("an empty row after a trailing line break is drawn as the indent", () => {
    expect(inputLayout(prompt, insert(emptyEditor, "안녕\n"), 79, 10).rows.at(-1)).toEqual({
      prompt: "",
      text: indent,
    });
  });

  test("a label that leaves fewer than ten columns wraps every row at the full width", () => {
    const layout = inputLayout("[카톡 검색: 회식] >", insert(emptyEditor, "abcdefghij"), 23, 10);
    expect(layout.rows).toEqual([
      { prompt: "[카톡 검색: 회식] >", text: " abc" },
      { prompt: "", text: "defghij" },
    ]);
  });
});

describe("borders", () => {
  test("plain borders are a rule exactly as wide as asked", () => {
    expect(topBorder(10, undefined, 0)).toBe("─".repeat(10));
    expect(bottomBorder(10, 0)).toBe("─".repeat(10));
  });

  test("the top border carries the working status and the rows hidden above", () => {
    expect(topBorder(40, "⠋ 불러오는 중…", 2)).toBe(
      `─── ⠋ 불러오는 중… ─── ↑ 2 more ${"─".repeat(8)}`,
    );
    expect(bottomBorder(20, 3)).toBe(`─── ↓ 3 more ${"─".repeat(7)}`);
  });

  test("the bottom border counts the entries added below a scrolled-up viewport", () => {
    expect(bottomBorder(24, 0, 2)).toBe(`─── ↓ 새 메시지 2 ${"─".repeat(6)}`);
  });

  test("a label wider than the border is cut to its width", () => {
    expect(Bun.stringWidth(topBorder(8, "⠋ 불러오는 중…", 0))).toBe(8);
  });
});

describe("footerLines", () => {
  const info = {
    location: "카톡 › 엄마",
    services: ["카톡", "슬랙"],
    unread: 7,
    version: "termsg 0.1.0 demo",
  };

  test("puts the location and services first, then unread left and the version right", () => {
    expect(footerLines(info, 40)).toEqual([
      "카톡 › 엄마 • 카톡 · 슬랙",
      `안 읽음 7${" ".repeat(40 - 9 - 17)}termsg 0.1.0 demo`,
    ]);
  });

  test("both lines are cut to the width", () => {
    const [first, second] = footerLines(info, 12);
    expect(Bun.stringWidth(first)).toBeLessThanOrEqual(12);
    expect(second).toBe("안 읽음 7");
  });
});
