import { describe, expect, test } from "bun:test";
import { remember } from "./history.ts";
import { applyKey, emptyEditor, insert, masked, textOf, type EditMode } from "./line-editor.ts";
import { NO_KEY } from "./line-editor.test-support.ts";

const GEOMETRY = { prompt: "[슬랙 연결: Token] >", width: 40 };
const SECRET: EditMode = { remember: false, secret: true };
const FLOW: EditMode = { remember: false, secret: false };
const withHistory = { ...emptyEditor, history: remember(emptyEditor.history, "/연결 슬랙") };

describe("an editor in a flow", () => {
  test("a secret is drawn as one dot per grapheme, line breaks included", () => {
    expect(masked(insert(emptyEditor, "가a\nb")).chars).toEqual(["•", "•", "•", "•"]);
  });

  test("Enter after a backslash submits a secret with the backslash", () => {
    const action = applyKey(
      insert(emptyEditor, "pw\\"),
      "",
      { ...NO_KEY, return: true },
      GEOMETRY,
      SECRET,
    );
    expect(action).toMatchObject({ kind: "submit", text: "pw\\" });
  });

  test("a submitted answer is not remembered", () => {
    const action = applyKey(
      insert(withHistory, "team-a"),
      "",
      { ...NO_KEY, return: true },
      GEOMETRY,
      FLOW,
    );
    expect(action.kind === "submit" && action.editor.history.entries).toEqual(["/연결 슬랙"]);
  });

  test("↑ in a secret moves within the dots and never recalls history into it", () => {
    const editor = insert(withHistory, "ab\ncd");
    const action = applyKey(editor, "", { ...NO_KEY, upArrow: true }, GEOMETRY, SECRET);
    expect(action.kind === "edit" && textOf(action.editor)).toBe("ab\ncd");
    const empty = applyKey(withHistory, "", { ...NO_KEY, upArrow: true }, GEOMETRY, SECRET);
    expect(empty.kind === "edit" && textOf(empty.editor)).toBe("");
  });
});
