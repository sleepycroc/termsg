import { Box, Static, useCursor, useInput, usePaste, useWindowSize } from "ink";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import pkg from "../../package.json" with { type: "json" };
import { isCancel } from "../core/input.ts";
import { assertNever } from "../core/types.ts";
import { TUI_TEXTS } from "./account-texts.ts";
import { Entry } from "./Entry.tsx";
import { TooSmall, tooSmall, useViewport, viewportHeight, ViewportRows } from "./Fullscreen.tsx";
import { footerLines, inputLayout, lineWidth } from "./layout.ts";
import {
  applyKey,
  emptyEditor,
  insert,
  masked,
  type EditMode,
  type LineEditor,
} from "./line-editor.ts";
import { locationText, tag } from "./lines.ts";
import { Live, maxInputRows, ROWS_ABOVE_INPUT } from "./Live.tsx";
import { afterEdit, closedPicker, listRows, openList, pickKey, type Picker } from "./picker.ts";
import { useRun } from "./run-context.ts";
import type { FlowView } from "./accounts-flow.ts";
import { stopBrowsing } from "./history.ts";
import { stepRows } from "./step-view.ts";
import type { Busy, Session, Snapshot } from "./session.ts";
import { suggestions, type SuggestContext, type SuggestionView } from "./suggest.ts";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_MS = 80;

function busyText(busy: Busy): string | undefined {
  switch (busy) {
    case "login":
      return TUI_TEXTS.loginWorking;
    case "verifying":
      return "로그인 확인 중…";
    case "disconnecting":
      return "연결 해제 중…";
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

/** The editor and the suggestion list under it change together, key by key. */
interface Composer {
  readonly editor: LineEditor;
  readonly picker: Picker;
}

const emptyComposer: Composer = { editor: emptyEditor, picker: closedPicker };

const noSuggestions = (): SuggestionView | undefined => undefined;

/** A flow question without choices (a secret above all) gets no list, so nothing typed is matched. */
const suggestFor = (snapshot: Snapshot) =>
  snapshot.flow !== undefined && snapshot.flow.choices === undefined ? noSuggestions : suggestions;

/** Lines typed in a flow or pick mode stay out of ↑ history; a secret field shows dots. */
const editModeOf = ({ flow }: Snapshot): EditMode => ({
  remember: flow === undefined,
  secret: flow?.secret === true,
});

export function App({ session, demo }: { readonly session: Session; readonly demo: boolean }) {
  const snapshot = useSyncExternalStore(
    (listener) => session.subscribe(listener),
    () => session.snapshot(),
  );
  const { mode, epoch, close } = useRun();
  const size = useWindowSize();
  const { columns } = size;
  const fullscreen = mode === "fullscreen";
  const { setCursorPosition } = useCursor();
  const latest = useRef(emptyComposer);
  const [rendered, setComposer] = useState(emptyComposer);
  /** Whether the editor holds the text of a secret field. */
  const secretField = useRef(false);
  /**
   * The composer, with a secret cleared once its field is gone however the field ended (answered,
   * Esc, /취소, a failure, an abort): the text would otherwise show unmasked and Enter would send it.
   */
  const settled = (flow: FlowView | undefined): Composer => {
    const secret = flow?.secret === true;
    if (secretField.current && !secret) {
      const history = stopBrowsing(latest.current.editor.history);
      latest.current = { editor: { ...emptyEditor, history }, picker: closedPicker };
    }
    secretField.current = secret;
    return latest.current;
  };
  const composer = settled(snapshot.flow);
  if (composer !== rendered) setComposer(composer);
  const { editor, picker } = composer;
  const context = useMemo(
    (): SuggestContext => ({
      knownChats: (service) => session.knownChats(service),
      requestChats: (service) => session.requestChats(service),
      services: () => session.snapshot().services,
      flowChoices: () => session.snapshot().flow?.choices,
    }),
    [session],
  );
  const suggest = suggestFor(snapshot);
  const shown = snapshot.flow?.secret === true ? masked(editor) : editor;
  const status = busyText(snapshot.busy);
  const spinner = useSpinner(status !== undefined);

  useEffect(() => {
    if (snapshot.quit) close();
  }, [snapshot.quit, close]);

  const update = (next: Composer) => {
    latest.current = next;
    setComposer(next);
  };

  const width = lineWidth(columns);
  useEffect(() => session.layout(width), [session, width]);
  const step = stepRows(snapshot.flow?.step, snapshot.now);
  // The list takes the rows the editor's text does not need, and gives them up first.
  const budget = maxInputRows(size, step.length);
  const textRows = inputLayout(snapshot.prompt, shown, width, budget).rows.length;
  const list = listRows(openList(editor, picker, suggest, context), budget - textRows);
  const extra = list.length + step.length;
  const input = inputLayout(snapshot.prompt, shown, width, maxInputRows(size, extra));
  const height = fullscreen ? viewportHeight(size, input.rows.length + extra) : 0;
  const viewport = useViewport(snapshot.entries, width, height, fullscreen);

  useInput((typed, key) => {
    if (viewport.page(key)) return;
    // The session may have moved on since this render (a flow starting or ending).
    const now = session.snapshot();
    const current = settled(now.flow);
    const editMode = editModeOf(now);
    const open = openList(current.editor, current.picker, suggestFor(now), context);
    const picked =
      open === undefined ? undefined : pickKey(current.editor, current.picker, open, key, editMode);
    // Esc with no list open leaves the flow: the first Esc closes a list, the second cancels.
    if (picked === undefined && key.escape && session.cancel()) return;
    // The same wrap the editor is drawn with, so ↑/↓ move by the rows on screen.
    const action =
      picked?.action ??
      applyKey(current.editor, typed, key, { prompt: now.prompt, width }, editMode);
    const nextPicker = picked?.picker ?? current.picker;
    switch (action.kind) {
      case "edit":
        update({
          editor: action.editor,
          picker: afterEdit(nextPicker, current.editor, action.editor),
        });
        return;
      case "submit":
        // While a login is verified only /취소 gets through; the typed text stays.
        if (now.flow?.working !== undefined && !isCancel(action.text)) return;
        update({ editor: action.editor, picker: closedPicker });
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
  usePaste((text) => {
    const current = settled(session.snapshot().flow);
    const next = insert(current.editor, text);
    update({ editor: next, picker: afterEdit(current.picker, current.editor, next) });
  });

  if (fullscreen && tooSmall(size)) {
    setCursorPosition(undefined);
    return <TooSmall columns={columns} />;
  }
  // The real terminal cursor sits at the edit point, where the IME draws its composition.
  const above = height + ROWS_ABOVE_INPUT + step.length;
  setCursorPosition({ x: input.cursor.x, y: above + input.cursor.y });
  const footer = footerLines(
    {
      location: locationText(snapshot.view),
      services: snapshot.connected.map(tag),
      unread: snapshot.unread,
      version: `termsg ${pkg.version}${demo ? " demo" : ""}`,
    },
    width,
  );

  const live = (
    <Live
      width={width}
      step={step}
      input={input}
      status={status === undefined ? undefined : `${spinner} ${status}`}
      footer={footer}
      unseen={viewport.unseen}
      list={list}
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
