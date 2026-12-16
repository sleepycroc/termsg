import { describe, expect, test } from "bun:test";
import { bodyRows, frameLayout, inputLayout, MAX_INPUT_ROWS, statusLine } from "./layout.ts";
import { emptyEditor, insert, moveTo } from "./line-editor.ts";

const SYLLABLES = "가나다라마바사아자차카타파하";
const korean = (count: number) =>
  Array.from({ length: count }, (_, index) => SYLLABLES[index % SYLLABLES.length]).join("");

describe("frameLayout", () => {
  test("an empty line keeps a one-row box on the last three rows with the cursor after the prompt", () => {
    expect(frameLayout({ columns: 80, rows: 24 }, ">", emptyEditor)).toEqual({
      kind: "full",
      bodyHeight: 19,
      bodyWidth: 80,
      input: { rows: [{ prompt: ">", text: " " }], cursor: { x: 2, y: 0 } },
      cursor: { x: 4, y: 22 },
    });
  });

  test("wrapped Korean input grows the box upward and puts the cursor at the edit point", () => {
    const editor = insert(emptyEditor, korean(20));
    const layout = frameLayout({ columns: 40, rows: 12 }, ">", editor);
    if (layout.kind !== "full") throw new Error("expected the full layout");
    expect(layout.input.rows).toEqual([
      { prompt: ">", text: ` ${korean(17)}` },
      { prompt: "", text: korean(20).slice(17) },
    ]);
    expect(layout.bodyHeight).toBe(6);
    expect(layout.cursor).toEqual({ x: 8, y: 10 });
  });

  test("input taller than the box shows the rows holding the cursor", () => {
    const long = insert(emptyEditor, korean(200));
    const atEnd = frameLayout({ columns: 40, rows: 24 }, ">", long);
    const atStart = frameLayout({ columns: 40, rows: 24 }, ">", moveTo(long, 0));
    if (atEnd.kind !== "full" || atStart.kind !== "full") throw new Error("expected full layouts");
    expect(atEnd.input.rows).toHaveLength(MAX_INPUT_ROWS);
    expect(atEnd.cursor.y).toBe(22);
    expect(atStart.input.rows[0]?.prompt).toBe(">");
    expect(atStart.cursor).toEqual({ x: 4, y: 18 });
  });

  test("below 6 rows or 20 columns the frame is too small", () => {
    expect(frameLayout({ columns: 20, rows: 5 }, ">", emptyEditor).kind).toBe("tooSmall");
    expect(frameLayout({ columns: 19, rows: 24 }, ">", emptyEditor).kind).toBe("tooSmall");
  });

  test("at the minimum size one body row remains", () => {
    const layout = frameLayout({ columns: 20, rows: 6 }, ">", insert(emptyEditor, korean(30)));
    expect(layout.kind === "full" && layout.bodyHeight).toBe(1);
  });
});

describe("inputLayout", () => {
  test("a prompt wider than a row keeps its bold part on every row it spans", () => {
    expect(inputLayout("[카톡] >", insert(emptyEditor, "안녕"), 4, 5).rows).toEqual([
      { prompt: "[카", text: "" },
      { prompt: "톡] ", text: "" },
      { prompt: ">", text: " 안" },
      { prompt: "", text: "녕" },
    ]);
  });
});

describe("bodyRows", () => {
  test("wraps by display width so Korean never crosses the edge", () => {
    expect(bodyRows([{ tone: "dim", text: "가나다라" }], 5)).toEqual([
      { tone: "dim", text: "가나" },
      { tone: "dim", text: "다라" },
    ]);
  });
});

describe("statusLine", () => {
  test("joins every part when they fit", () => {
    expect(statusLine(["[슬랙] network: offline", "[메일] auth: expired"], 80)).toBe(
      "[슬랙] network: offline · [메일] auth: expired",
    );
  });

  test("summarizes the rest as a count when they do not fit", () => {
    expect(statusLine(["[카톡] 엄마: 밥 먹었니", "[디코] 게임방: 11시"], 24)).toBe(
      "[카톡] 엄마: 밥 … 외 1건",
    );
  });
});
