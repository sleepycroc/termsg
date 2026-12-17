import { describe, expect, test } from "bun:test";
import {
  applyKey,
  backspace,
  cursorPosition,
  deleteForward,
  emptyEditor,
  insert,
  moveTo,
  textOf,
  type LineEditor,
} from "./line-editor.ts";
import { GEOMETRY, NO_KEY } from "./line-editor.test-support.ts";

/** Column of the edit point inside the line itself: no prompt, no wrapping. */
const cursorColumn = (editor: LineEditor) => cursorPosition("", editor, 1_000).x - 1;

describe("cursor position", () => {
  const prompt = "[카톡 → 엄마] >";
  const middle = moveTo(insert(emptyEditor, "안녕하세요"), 3);

  test("counts the Korean prompt and the Korean text before the cursor by display width", () => {
    expect(cursorPosition(prompt, middle, 100)).toEqual({ x: 22, y: 0 });
  });

  test("wraps onto the next rows when the line is wider than the terminal", () => {
    // "[카톡 → 엄" | "마] > 안녕" | "하세요"
    expect(cursorPosition(prompt, middle, 10)).toEqual({ x: 2, y: 2 });
  });

  test("a wide character that would straddle the right edge starts the next row", () => {
    // "[카톡 → " | "엄마] > " | "안녕하세" | "요": each row leaves one column empty.
    expect(cursorPosition(prompt, middle, 9)).toEqual({ x: 6, y: 2 });
  });

  test("a row filled exactly puts the cursor at the start of the next row", () => {
    expect(cursorPosition(prompt, moveTo(middle, 2), 10)).toEqual({ x: 0, y: 2 });
  });
});

describe("line breaks", () => {
  const twoLines = insert(emptyEditor, "abc\r\nde");

  test("a line break starts a new row: the cursor after it is at column 0 of the next row", () => {
    expect(twoLines.chars).toEqual(["a", "b", "c", "\n", "d", "e"]);
    expect(cursorPosition(">", moveTo(twoLines, 4), 80)).toEqual({ x: 0, y: 1 });
    expect(cursorPosition(">", twoLines, 80)).toEqual({ x: 2, y: 1 });
  });

  test("backspace at the start of the second line joins it with the first", () => {
    expect(textOf(backspace(moveTo(twoLines, 4)))).toBe("abcde");
  });

  test("Home and End move within the line the cursor is on", () => {
    const home = applyKey(twoLines, "", { ...NO_KEY, home: true }, GEOMETRY);
    expect(home.kind === "edit" && home.editor.cursor).toBe(4);
    const end = applyKey(moveTo(twoLines, 1), "", { ...NO_KEY, end: true }, GEOMETRY);
    expect(end.kind === "edit" && end.editor.cursor).toBe(3);
  });

  test("a raw chunk ending in a bare \\n inserts it and does not submit", () => {
    const action = applyKey(emptyEditor, "a\n", NO_KEY, GEOMETRY);
    expect(action.kind === "edit" && action.editor.chars).toEqual(["a", "\n"]);
  });

  test("a raw chunk ending in \\\\ and Enter breaks the line instead of submitting", () => {
    const action = applyKey(emptyEditor, "a\\\r", NO_KEY, GEOMETRY);
    expect(action.kind === "edit" && action.editor.chars).toEqual(["a", "\n"]);
  });
});

describe("cursor column", () => {
  test("counts each Korean syllable as two columns", () => {
    expect(cursorColumn(insert(emptyEditor, "안녕"))).toBe(4);
  });

  test("stays correct after inserting in the middle of Korean text", () => {
    const editor = insert(moveTo(insert(emptyEditor, "안녕하세요"), 2), "a반");
    expect(textOf(editor)).toBe("안녕a반하세요");
    expect(cursorColumn(editor)).toBe(7);
  });

  test("stays correct after deleting in the middle of Korean text", () => {
    const editor = backspace(moveTo(insert(emptyEditor, "안녕하세요"), 3));
    expect(textOf(editor)).toBe("안녕세요");
    expect(cursorColumn(editor)).toBe(4);
  });

  test("Delete removes the syllable after the cursor and keeps the column", () => {
    const editor = deleteForward(moveTo(insert(emptyEditor, "안녕하세요"), 1));
    expect(textOf(editor)).toBe("안하세요");
    expect(cursorColumn(editor)).toBe(2);
  });

  test("moves by whole grapheme clusters, never inside a decomposed syllable", () => {
    const decomposed = "\u1100\u1161";
    const editor = moveTo(insert(emptyEditor, `${decomposed}b`), 1);
    expect(cursorColumn(editor)).toBe(Bun.stringWidth(decomposed));
    expect(textOf(backspace(editor))).toBe("b");
  });
});

describe("applyKey", () => {
  test("inserts an IME-committed syllable at the cursor", () => {
    const editor = moveTo(insert(emptyEditor, "안세요"), 1);
    const action = applyKey(editor, "녕", NO_KEY, GEOMETRY);
    expect(action.kind === "edit" && textOf(action.editor)).toBe("안녕세요");
  });

  test("Enter submits the whole line and clears it", () => {
    const action = applyKey(
      insert(emptyEditor, "엄마"),
      "\r",
      { ...NO_KEY, return: true },
      GEOMETRY,
    );
    expect(action.kind === "submit" && action.text).toBe("엄마");
    expect(action.kind === "submit" && textOf(action.editor)).toBe("");
  });

  test("Shift+Enter inserts a line break at the cursor instead of submitting", () => {
    const editor = moveTo(insert(emptyEditor, "안녕잘"), 2);
    const action = applyKey(editor, "\r", { ...NO_KEY, return: true, shift: true }, GEOMETRY);
    expect(action.kind === "edit" && action.editor.chars).toEqual(["안", "녕", "\n", "잘"]);
  });

  test("Ctrl+C quits", () => {
    expect(applyKey(emptyEditor, "c", { ...NO_KEY, ctrl: true }, GEOMETRY)).toEqual({
      kind: "quit",
    });
  });
});
