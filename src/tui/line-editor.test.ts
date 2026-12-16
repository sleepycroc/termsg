import { describe, expect, test } from "bun:test";
import type { Key } from "ink";
import {
  applyKey,
  backspace,
  cursorColumn,
  deleteForward,
  emptyEditor,
  insert,
  moveTo,
  textOf,
} from "./line-editor.ts";

const NO_KEY: Key = {
  upArrow: false,
  downArrow: false,
  leftArrow: false,
  rightArrow: false,
  pageDown: false,
  pageUp: false,
  home: false,
  end: false,
  return: false,
  escape: false,
  ctrl: false,
  shift: false,
  tab: false,
  backspace: false,
  delete: false,
  meta: false,
  super: false,
  hyper: false,
  capsLock: false,
  numLock: false,
};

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
    const action = applyKey(editor, "녕", NO_KEY);
    expect(action.kind === "edit" && textOf(action.editor)).toBe("안녕세요");
  });

  test("Enter submits the whole line and clears it", () => {
    const action = applyKey(insert(emptyEditor, "엄마"), "\r", { ...NO_KEY, return: true });
    expect(action).toEqual({ kind: "submit", lines: ["엄마"], editor: emptyEditor });
  });

  test("a chunk with line breaks submits each finished line and keeps the rest", () => {
    const action = applyKey(insert(emptyEditor, "/"), "카톡\r엄마\n안", NO_KEY);
    expect(action.kind === "submit" && action.lines).toEqual(["/카톡", "엄마"]);
    expect(action.kind === "submit" && textOf(action.editor)).toBe("안");
  });

  test("Ctrl+C quits", () => {
    expect(applyKey(emptyEditor, "c", { ...NO_KEY, ctrl: true })).toEqual({ kind: "quit" });
  });

  test("up and down arrows are ignored", () => {
    expect(applyKey(emptyEditor, "", { ...NO_KEY, upArrow: true })).toEqual({ kind: "ignore" });
    expect(applyKey(emptyEditor, "", { ...NO_KEY, downArrow: true })).toEqual({ kind: "ignore" });
  });
});
