import { Static, useCursor, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import pkg from "../../package.json" with { type: "json" };
import { assertNever, type ServiceId } from "../core/types.ts";
import { Entry } from "./Entry.tsx";
import { footerLines, inputLayout, lineWidth } from "./layout.ts";
import { applyKey, emptyEditor, type LineEditor } from "./line-editor.ts";
import { locationText, tag } from "./lines.ts";
import { Live, ROWS_ABOVE_INPUT } from "./Live.tsx";
import { useRegular } from "./regular-context.ts";
import type { Busy, Session } from "./session.ts";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_MS = 80;

function busyText(busy: Busy): string | undefined {
  switch (busy) {
    case "sending":
      return "보내는 중…";
    case "loading":
      return "불러오는 중…";
    case "idle":
      return undefined;
    default:
      return assertNever(busy);
  }
}

function useSpinner(active: boolean): string {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = active
      ? setInterval(() => setFrame((n) => (n + 1) % SPINNER.length), SPINNER_MS)
      : undefined;
    return () => clearInterval(timer);
  }, [active]);
  return SPINNER[frame] ?? "";
}

export interface AppInfo {
  readonly services: readonly ServiceId[];
  readonly demo: boolean;
}

export function App({ session, info }: { readonly session: Session; readonly info: AppInfo }) {
  const snapshot = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.snapshot(),
  );
  const { epoch, close } = useRegular();
  const { columns } = useWindowSize();
  const { setCursorPosition } = useCursor();
  const latest = useRef(emptyEditor);
  const [editor, setEditor] = useState(emptyEditor);
  const status = busyText(snapshot.busy);
  const spinner = useSpinner(status !== undefined);

  useEffect(() => {
    if (snapshot.quit) close();
  }, [snapshot.quit, close]);

  const update = (next: LineEditor) => {
    latest.current = next;
    setEditor(next);
  };

  const width = lineWidth(columns);

  useInput((input, key) => {
    // The same wrap the editor is drawn with, so ↑/↓ move by the rows on screen.
    const action = applyKey(latest.current, input, key, { prompt: snapshot.prompt, width });
    switch (action.kind) {
      case "edit":
        update(action.editor);
        return;
      case "submit":
        update(action.editor);
        for (const line of action.lines) session.submit(line);
        return;
      case "quit":
        close();
        return;
      case "ignore":
        return;
      default:
        assertNever(action);
    }
  });

  const input = inputLayout(snapshot.prompt, editor, width);
  // The real terminal cursor sits at the edit point, where the IME draws its composition.
  setCursorPosition({ x: input.cursor.x, y: ROWS_ABOVE_INPUT + input.cursor.y });
  const footer = footerLines(
    {
      location: locationText(snapshot.view),
      services: info.services.map(tag),
      unread: snapshot.unread,
      version: `termsg ${pkg.version}${info.demo ? " demo" : ""}`,
    },
    width,
  );

  return (
    <>
      <Static key={epoch} items={[...snapshot.entries]}>
        {(entry) => <Entry key={entry.id} entry={entry} width={width} />}
      </Static>
      <Live
        width={width}
        input={input}
        status={status === undefined ? undefined : `${spinner} ${status}`}
        footer={footer}
      />
    </>
  );
}
