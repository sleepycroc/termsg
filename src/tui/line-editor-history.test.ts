import { describe, expect, test } from "bun:test";
import type { Key } from "ink";
import { HISTORY_LIMIT } from "./history.ts";
import {
  applyKey,
  backspace,
  deleteForward,
  emptyEditor,
  insert,
  moveTo,
  textOf,
  type LineEditor,
} from "./line-editor.ts";
import { GEOMETRY, NO_KEY } from "./line-editor.test-support.ts";

/** Applies a key that must keep the editor an editor: arrows never submit, quit or pick anything. */
function press(editor: LineEditor, key: Partial<Key>, geometry = GEOMETRY): LineEditor {
  const action = applyKey(editor, "", { ...NO_KEY, ...key }, geometry);
  if (action.kind !== "edit" && action.kind !== "submit") throw new Error(action.kind);
  return action.editor;
}

const up = (editor: LineEditor, geometry = GEOMETRY) => press(editor, { upArrow: true }, geometry);
const down = (editor: LineEditor, geometry = GEOMETRY) =>
  press(editor, { downArrow: true }, geometry);
const submit = (editor: LineEditor, text: string) => press(insert(editor, text), { return: true });
const submitAll = (...lines: string[]) => lines.reduce(submit, emptyEditor);

describe("input history", () => {
  test("up on an empty line recalls the newest entry, then older ones, and stops at the oldest", () => {
    const editor = submitAll("첫째", "둘째", "셋째");
    expect(textOf(up(editor))).toBe("셋째");
    expect(textOf(up(up(editor)))).toBe("둘째");
    expect(textOf(up(up(up(up(editor)))))).toBe("첫째");
  });

  test("down moves forward through the entries and past the newest restores the draft", () => {
    const browsing = up(up(submitAll("a", "b")));
    expect(textOf(down(browsing))).toBe("b");
    const draft = moveTo(insert(submitAll("a", "b"), "초안"), 0);
    expect(textOf(down(up(draft)))).toBe("초안");
    expect(textOf(down(down(up(up(draft)))))).toBe("초안");
  });

  test("an empty draft is restored too, and down alone does nothing to the history", () => {
    const editor = submitAll("a");
    expect(textOf(down(down(up(editor))))).toBe("");
    expect(textOf(down(editor))).toBe("");
  });

  test("up with no history leaves the line alone", () => {
    expect(textOf(up(insert(emptyEditor, "abc")))).toBe("abc");
    expect(textOf(up(emptyEditor))).toBe("");
  });

  test("up with text and the cursor after column 0 goes to the line start instead of recalling", () => {
    const typed = insert(submitAll("old"), "abc");
    const home = up(typed);
    expect(textOf(home)).toBe("abc");
    expect(home.cursor).toBe(0);
    expect(textOf(up(home))).toBe("old");
  });

  test("down on the last line when not browsing goes to the line end", () => {
    const typed = moveTo(insert(submitAll("old"), "abc"), 1);
    const end = down(typed);
    expect(textOf(end)).toBe("abc");
    expect(end.cursor).toBe(3);
  });

  test("a submitted line is stored trimmed and an empty one is not stored", () => {
    const editor = submit(submit(submitAll("  안녕  "), "   "), "");
    expect(textOf(up(editor))).toBe("안녕");
    expect(textOf(up(up(editor)))).toBe("안녕");
  });

  test("a duplicate moves to the newest position instead of being added twice", () => {
    const editor = submitAll("a", "b", "a");
    expect(editor.history.entries).toEqual(["b", "a"]);
    expect(textOf(up(up(editor)))).toBe("b");
  });

  test("at most 100 entries are kept, dropping the oldest", () => {
    const lines = Array.from({ length: HISTORY_LIMIT + 5 }, (_, index) => `줄${index}`);
    const { entries } = submitAll(...lines).history;
    expect(entries).toHaveLength(HISTORY_LIMIT);
    expect(entries[0]).toBe("줄5");
    expect(entries.at(-1)).toBe(`줄${HISTORY_LIMIT + 4}`);
  });

  test("a multi-line paste is stored as one entry holding all of the submitted text", () => {
    const action = applyKey(emptyEditor, "안녕\n반갑\n끝", NO_KEY, GEOMETRY);
    if (action.kind !== "submit") throw new Error(action.kind);
    expect(action.lines).toEqual(["안녕", "반갑"]);
    expect(action.editor.history.entries).toEqual(["안녕 반갑"]);
    expect(textOf(action.editor)).toBe("끝");
  });

  test("editing while browsing ends browsing: the edit is the draft and up restarts at the newest", () => {
    const edited = insert(up(up(submitAll("a", "b"))), "x");
    expect(textOf(edited)).toBe("ax");
    const recalled = up(moveTo(edited, 0));
    expect(textOf(recalled)).toBe("b");
    expect(textOf(down(recalled))).toBe("ax");
  });

  test("deleting while browsing also ends browsing", () => {
    const browsing = up(submitAll("a", "bc"));
    const trimmed = up(backspace(browsing));
    expect(textOf(trimmed)).toBe("b");
    expect(trimmed.cursor).toBe(0);
    expect(textOf(up(deleteForward(moveTo(browsing, 0))))).toBe("bc");
  });

  test("moving the cursor while browsing keeps browsing", () => {
    const browsing = moveTo(up(submitAll("a", "bc")), 1);
    expect(textOf(up(browsing))).toBe("a");
    expect(textOf(down(up(browsing)))).toBe("bc");
  });
});

describe("input history on wrapped lines", () => {
  /** ">" and a space, then 25 letters, wrapped at 10 columns: rows of 8, 10 and 7 letters. */
  const narrow = { prompt: ">", width: 10 };
  const wrapped = insert(submitAll("old"), "abcdefghijklmnopqrstuvwxy");

  test("up in a later row moves the cursor up a row instead of recalling", () => {
    const row1 = up(wrapped, narrow);
    expect(row1.cursor).toBe(15);
    expect(row1.history.index).toBe(-1);
    const row0 = up(row1, narrow);
    expect(row0.cursor).toBe(5);
    expect(textOf(row0)).toBe(textOf(wrapped));
  });

  test("up in the first row mid-line goes to the start, and only then recalls", () => {
    const start = up(moveTo(wrapped, 5), narrow);
    expect(start.cursor).toBe(0);
    expect(textOf(start)).toBe(textOf(wrapped));
    expect(textOf(up(start, narrow))).toBe("old");
  });

  test("down in an earlier row moves the cursor down a row instead of leaving the line", () => {
    expect(down(moveTo(wrapped, 5), narrow).cursor).toBe(15);
    expect(down(moveTo(wrapped, 15), narrow).cursor).toBe(25);
  });

  test("while browsing a long entry, down in the middle rows moves the cursor, not the entry", () => {
    const long = submitAll("abcdefghijklmnopqrstuvwxy", "short");
    const browsing = up(long, narrow);
    expect(textOf(browsing)).toBe("short");
    const entry = up(browsing, narrow);
    expect(textOf(entry)).toBe("abcdefghijklmnopqrstuvwxy");
    expect(down(moveTo(entry, 5), narrow).cursor).toBe(15);
    expect(textOf(down(moveTo(entry, 5), narrow))).toBe(textOf(entry));
  });
});
