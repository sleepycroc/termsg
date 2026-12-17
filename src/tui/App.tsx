import { Box, Static, useCursor, useInput, usePaste, useWindowSize } from "ink";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import pkg from "../../package.json" with { type: "json" };
import { assertNever, type ServiceId } from "../core/types.ts";
import { Entry } from "./Entry.tsx";
import {
  fullscreenInputRows,
  TooSmall,
  useViewport,
  viewportHeight,
  ViewportRows,
} from "./Fullscreen.tsx";
import { footerLines, inputLayout, lineWidth, MAX_INPUT_ROWS } from "./layout.ts";
import { applyKey, emptyEditor, insert, type LineEditor } from "./line-editor.ts";
import { locationText, tag } from "./lines.ts";
import { Live, ROWS_ABOVE_INPUT } from "./Live.tsx";
import { useRun } from "./run-context.ts";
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
  const { mode, epoch, close } = useRun();
  const size = useWindowSize();
  const { columns } = size;
  const fullscreen = mode === "fullscreen";
  const maxInputRows = fullscreen ? fullscreenInputRows(size) : MAX_INPUT_ROWS;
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
  const input = inputLayout(snapshot.prompt, editor, width, maxInputRows ?? 1);
  const height = fullscreen ? viewportHeight(size, input.rows.length) : 0;
  const viewport = useViewport(snapshot.entries, width, height, fullscreen);

  useInput((typed, key) => {
    if (viewport.page(key)) return;
    // The same wrap the editor is drawn with, so ↑/↓ move by the rows on screen.
    const action = applyKey(latest.current, typed, key, { prompt: snapshot.prompt, width });
    switch (action.kind) {
      case "edit":
        update(action.editor);
        return;
      case "submit":
        update(action.editor);
        session.submit(action.text);
        viewport.toNewest();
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
  // A bracketed paste goes into the editor, line breaks included; only Enter sends it.
  usePaste((text) => update(insert(latest.current, text)));

  if (maxInputRows === undefined) {
    setCursorPosition(undefined);
    return <TooSmall columns={columns} />;
  }
  // The real terminal cursor sits at the edit point, where the IME draws its composition.
  setCursorPosition({ x: input.cursor.x, y: height + ROWS_ABOVE_INPUT + input.cursor.y });
  const footer = footerLines(
    {
      location: locationText(snapshot.view),
      services: info.services.map(tag),
      unread: snapshot.unread,
      version: `termsg ${pkg.version}${info.demo ? " demo" : ""}`,
    },
    width,
  );

  const live = (
    <Live
      width={width}
      input={input}
      status={status === undefined ? undefined : `${spinner} ${status}`}
      footer={footer}
      unseen={viewport.unseen}
    />
  );

  // Fullscreen slices rows into its viewport: Ink would replay `<Static>` on every full clear.
  return fullscreen ? (
    <Box flexDirection="column" height={size.rows}>
      <ViewportRows rows={viewport.rows} width={width} height={height} />
      {live}
    </Box>
  ) : (
    <>
      <Static key={epoch} items={[...snapshot.entries]}>
        {(entry) => <Entry key={entry.id} entry={entry} width={width} />}
      </Static>
      {live}
    </>
  );
}
