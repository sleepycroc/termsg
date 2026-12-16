import { useApp, useCursor, useInput, useWindowSize } from "ink";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { assertNever } from "../core/types.ts";
import { FullFrame, TooSmall } from "./Frame.tsx";
import { anchoredBottom, bodyRows, frameLayout, statusLine } from "./layout.ts";
import { applyKey, emptyEditor, type LineEditor } from "./line-editor.ts";
import { bodyLines, screenTitle } from "./lines.ts";
import { followsNewest, growingItems, type Screen } from "./screen.ts";
import {
  freshScroll,
  scrollBy,
  scrollDelta,
  unseenItems,
  visibleTop,
  type Scroll,
} from "./scroll.ts";
import type { Busy, Session } from "./session.ts";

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

const scrollOf = (scroll: Scroll, screen: Screen): Scroll =>
  scroll.screenId === screen.id ? scroll : freshScroll(screen.id, followsNewest(screen));

export function App({ session }: { readonly session: Session }) {
  const snapshot = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.snapshot(),
  );
  const { screen } = snapshot;
  const { exit } = useApp();
  const size = useWindowSize();
  const { setCursorPosition } = useCursor();
  const latest = useRef(emptyEditor);
  const [editor, setEditor] = useState(emptyEditor);
  const [storedScroll, setScroll] = useState(() => freshScroll(-1, false));

  useEffect(() => {
    if (snapshot.quit) exit();
  }, [snapshot.quit, exit]);

  const layout = frameLayout(size, snapshot.prompt, editor);
  const bodyHeight = layout.kind === "full" ? layout.bodyHeight : 0;
  const rows = bodyRows(bodyLines(screen), size.columns);
  const frame = { rowCount: rows.length, height: bodyHeight, items: growingItems(screen) };
  const scroll = scrollOf(storedScroll, screen);

  const update = (next: LineEditor) => {
    latest.current = next;
    setEditor(next);
  };

  useInput((input, key) => {
    const delta = scrollDelta(key, bodyHeight);
    if (delta !== undefined) {
      setScroll((prev) => scrollBy(scrollOf(prev, screen), delta, frame));
      return;
    }
    // The input box is wrapped 2 columns of border and padding in on each side (see layout.ts).
    const geometry = { prompt: snapshot.prompt, width: Math.max(size.columns - 4, 1) };
    const action = applyKey(latest.current, input, key, geometry);
    switch (action.kind) {
      case "edit":
        update(action.editor);
        return;
      case "submit":
        update(action.editor);
        for (const line of action.lines) session.submit(line);
        // Sending in a chat jumps back to the newest message.
        setScroll((prev) => ({ ...scrollOf(prev, screen), follow: followsNewest(screen) }));
        return;
      case "quit":
        exit();
        return;
      case "ignore":
        return;
      default:
        assertNever(action);
    }
  });

  if (layout.kind === "tooSmall") {
    setCursorPosition(undefined);
    return <TooSmall size={size} />;
  }
  // The real terminal cursor sits at the edit point, where the IME draws its composition.
  setCursorPosition(layout.cursor);

  const top = visibleTop(scroll, frame);
  const shown = rows.slice(top, top + bodyHeight);
  const unseen = unseenItems(scroll, frame.items);
  const status = [
    busyText(snapshot.busy),
    ...screen.status,
    unseen > 0 ? `↓ 새 메시지 ${unseen}` : undefined,
  ].filter((part) => part !== undefined);

  return (
    <FullFrame
      size={size}
      title={screenTitle(screen)}
      body={followsNewest(screen) ? anchoredBottom(shown, bodyHeight) : shown}
      bodyHeight={bodyHeight}
      status={statusLine(status, size.columns)}
      input={layout.input}
    />
  );
}
