import { describe, expect, test } from "bun:test";
import type { Key } from "ink";
import { backspace, emptyEditor, insert, moveTo, textOf, type LineEditor } from "./line-editor.ts";
import { NO_KEY } from "./line-editor.test-support.ts";
import {
  afterEdit,
  closedPicker,
  complete,
  listRows,
  openList,
  pickKey,
  type OpenList,
  type Picker,
} from "./picker.ts";
import { NO_MATCH, stubContext, suggestions, type SuggestionView } from "./suggest.ts";

const context = stubContext([]);
const typed = (text: string): LineEditor => insert(emptyEditor, text);
const open = (editor: LineEditor, picker: Picker = closedPicker) =>
  openList(editor, picker, suggestions, context);
const press = (key: Partial<Key>): Key => ({ ...NO_KEY, ...key });

/** Plays keys on the open list the way the app does, returning the editor and the picker. */
function play(text: string, keys: readonly Partial<Key>[]) {
  let editor = typed(text);
  let picker = closedPicker;
  for (const key of keys) {
    const list = open(editor, picker);
    const picked = list === undefined ? undefined : pickKey(editor, picker, list, press(key));
    if (picked === undefined) throw new Error(`the list did not take ${JSON.stringify(key)}`);
    if (picked.action.kind === "edit") {
      picker = afterEdit(picked.picker, editor, picked.action.editor);
      editor = picked.action.editor;
    } else {
      return { editor, picker, action: picked.action };
    }
  }
  return { editor, picker, action: undefined };
}

const selectedLabel = (editor: LineEditor, picker: Picker) => {
  const list = open(editor, picker);
  return list?.view.items[list.selected]?.label;
};

describe("when the list is open", () => {
  test("a single line starting with / opens it, // and plain text do not", () => {
    expect(open(typed("/"))?.view.items).toHaveLength(11);
    expect(open(typed("//카톡"))).toBeUndefined();
    expect(open(typed("카톡"))).toBeUndefined();
  });

  test("a line break closes it, even with the edit point on the first line", () => {
    expect(open(moveTo(insert(typed("/카"), "\nx"), 2))).toBeUndefined();
  });

  test("it follows the text before the edit point", () => {
    const editor = moveTo(typed("/검색 회식"), 2);
    expect(open(editor)?.view.items.map((item) => item.label)).toEqual(["/검색"]);
    expect(open(typed("/검색 회식"))?.view.items).toEqual([]);
  });

  test("Esc dismisses it until the text changes", () => {
    const { editor, picker } = play("/카", [{ escape: true }]);
    expect(open(editor, picker)).toBeUndefined();
    const changed = insert(editor, "톡");
    const back = backspace(changed);
    const reopened = afterEdit(afterEdit(picker, editor, changed), changed, back);
    expect(textOf(back)).toBe("/카");
    expect(open(back, reopened)?.view.items[0]?.label).toBe("/카톡");
  });
});

describe("keys on the open list", () => {
  test("↓ moves down and wraps from the last item to the first, ↑ wraps back", () => {
    expect(selectedLabel(...pair(play("/", [{ downArrow: true }, { downArrow: true }])))).toBe(
      "/메일",
    );
    expect(selectedLabel(...pair(play("/", [{ upArrow: true }])))).toBe("/종료");
    expect(selectedLabel(...pair(play("/", [{ upArrow: true }, { downArrow: true }])))).toBe(
      "/문자",
    );
  });

  test("the selection starts over when the filter result changes", () => {
    const moved = play("/", [{ downArrow: true }]);
    expect(selectedLabel(moved.editor, moved.picker)).toBe("/슬랙");
    const next = insert(moved.editor, "s");
    expect(selectedLabel(next, afterEdit(moved.picker, moved.editor, next))).toBe("/문자");
  });

  test("Tab replaces the typed word with the command and a space", () => {
    const { editor } = play("/검", [{ tab: true }]);
    expect(textOf(editor)).toBe("/검색 ");
    expect(editor.cursor).toBe(4);
  });

  test("Enter runs a command as typed, with its history entry", () => {
    const { action } = play("/", [{ downArrow: true }, { downArrow: true }, { return: true }]);
    expect(action?.kind).toBe("submit");
    if (action?.kind !== "submit") return;
    expect(action.text).toBe("/메일");
    expect(action.editor.history.entries).toEqual(["/메일"]);
  });

  test("Enter on a command that needs an argument fills it in and keeps editing", () => {
    const { editor, action } = play("/검", [{ return: true }]);
    expect(action).toBeUndefined();
    expect(textOf(editor)).toBe("/검색 ");
  });

  test.each([["/zz"], ["/검색 "]])("with no item %j leaves Enter and ↑ to the editor", (text) => {
    const list = open(typed(text));
    expect(list?.view.items).toEqual([]);
    if (list === undefined) return;
    expect(pickKey(typed(text), closedPicker, list, press({ return: true }))).toBeUndefined();
    expect(pickKey(typed(text), closedPicker, list, press({ upArrow: true }))).toBeUndefined();
  });

  test("Shift+Enter and PageUp are left to the editor and the viewport", () => {
    const list = open(typed("/"));
    if (list === undefined) throw new Error("the list is closed");
    expect(pickKey(typed("/"), closedPicker, list, press({ return: true, shift: true }))).toBe(
      undefined,
    );
    expect(pickKey(typed("/"), closedPicker, list, press({ pageUp: true }))).toBeUndefined();
  });
});

const pair = ({ editor, picker }: { editor: LineEditor; picker: Picker }) =>
  [editor, picker] as const;

describe("complete", () => {
  test("replaces the rest of the word and keeps one space before the argument", () => {
    const editor = moveTo(typed("/검ㅅ 회식"), 2);
    expect(textOf(complete(editor, "/검색 "))).toBe("/검색 회식");
  });
});

describe("listRows", () => {
  const items = (count: number): SuggestionView => ({
    items: Array.from({ length: count }, (_, index) => ({
      label: `/${"x".repeat(index + 1)}`,
      description: `d${index}`,
      value: `/x${index} `,
      runs: true,
    })),
    emptyText: NO_MATCH,
  });
  const list = (count: number, selected = 0): OpenList => ({ view: items(count), selected });
  const texts = (rows: ReturnType<typeof listRows>) =>
    rows.map((row) =>
      row.kind === "note"
        ? row.text
        : `${row.selected ? "→ " : "  "}${row.label}${row.description}`,
    );

  test("pads the labels to the widest one shown and marks the selection", () => {
    expect(texts(listRows(list(2, 1), 10))).toEqual(["  /x   d0", "→ /xx  d1"]);
  });

  test("shows at most 8 items, then (i/n), with the selection kept in view", () => {
    const rows = texts(listRows(list(11, 10), 20));
    expect(rows).toHaveLength(9);
    expect(rows.at(-2)).toStartWith("→ /xxxxxxxxxxx");
    expect(rows.at(-1)).toBe("(11/11)");
  });

  test("shrinks to fewer items, then to (i/n) alone, then to nothing", () => {
    expect(texts(listRows(list(5), 5))).toHaveLength(5);
    expect(texts(listRows(list(5), 4))).toEqual([
      "→ /x    d0",
      "  /xx   d1",
      "  /xxx  d2",
      "(1/5)",
    ]);
    expect(texts(listRows(list(5), 2))).toEqual(["→ /x  d0", "(1/5)"]);
    expect(texts(listRows(list(5), 1))).toEqual(["(1/5)"]);
    expect(listRows(list(5), 0)).toEqual([]);
  });

  test("a no-match or hint row is one row or nothing", () => {
    expect(texts(listRows({ view: items(0), selected: 0 }, 3))).toEqual([NO_MATCH]);
    expect(listRows({ view: items(0), selected: 0 }, 0)).toEqual([]);
  });
});
