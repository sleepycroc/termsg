import { Text, useCursor, useInput, useWindowSize } from "ink";
import { useRef, useState } from "react";
import { assertNever } from "../core/types.ts";
import { applyKey, cursorColumn, emptyEditor, textOf, type LineEditor } from "./line-editor.ts";

export interface InputLineProps {
  readonly prompt: string;
  /** Row of the input line inside Ink's dynamic area. */
  readonly row: number;
  readonly onSubmit: (text: string) => void;
  readonly onQuit: () => void;
}

export function InputLine({ prompt, row, onSubmit, onQuit }: InputLineProps) {
  const latest = useRef(emptyEditor);
  const [editor, setEditor] = useState(emptyEditor);
  const { setCursorPosition } = useCursor();
  const { columns } = useWindowSize();

  const update = (next: LineEditor) => {
    latest.current = next;
    setEditor(next);
  };

  useInput((input, key) => {
    const action = applyKey(latest.current, input, key);
    switch (action.kind) {
      case "edit":
        update(action.editor);
        return;
      case "submit":
        update(action.editor);
        for (const line of action.lines) onSubmit(line);
        return;
      case "quit":
        onQuit();
        return;
      case "ignore":
        return;
      default:
        assertNever(action);
    }
  });

  // The real terminal cursor sits at the edit point, where the IME draws its composition.
  const offset = Bun.stringWidth(prompt) + 1 + cursorColumn(editor);
  setCursorPosition({ x: offset % columns, y: row + Math.floor(offset / columns) });

  return (
    <Text>
      <Text bold>{prompt}</Text> {textOf(editor)}
    </Text>
  );
}
