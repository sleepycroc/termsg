import type { Key } from "ink";
import { stopBrowsing } from "./history.ts";
import {
  enter,
  NORMAL_EDIT,
  textOf,
  type EditMode,
  type KeyAction,
  type LineEditor,
} from "./line-editor.ts";
import type { SuggestContext, SuggestionItem, SuggestionView } from "./suggest.ts";
import { graphemes } from "./wrap.ts";

/** Item rows shown at most; a longer list scrolls with an `(i/n)` row under it. */
export const MAX_ITEM_ROWS = 8;

/** The list's own state beside the editor: what Esc dismissed and which item is selected. */
export interface Picker {
  /** The text the list was dismissed for; it opens again once the text changes. */
  readonly dismissed: string | undefined;
  /** The items the selection belongs to; another result starts at the first item again. */
  readonly items: string;
  readonly index: number;
}

export const closedPicker: Picker = { dismissed: undefined, items: "", index: 0 };

export interface OpenList {
  readonly view: SuggestionView;
  readonly selected: number;
}

const itemsKey = (view: SuggestionView): string => view.items.map((item) => item.value).join("\n");

export type Suggest = (text: string, context: SuggestContext) => SuggestionView | undefined;

/**
 * The list for a single-line text the user has not dismissed it for, from what `suggest` returns
 * for the text before the edit point.
 */
export function openList(
  editor: LineEditor,
  picker: Picker,
  suggest: Suggest,
  context: SuggestContext,
): OpenList | undefined {
  if (editor.chars.includes("\n") || picker.dismissed === textOf(editor)) return undefined;
  const view = suggest(editor.chars.slice(0, editor.cursor).join(""), context);
  if (view === undefined) return undefined;
  const selected = itemsKey(view) === picker.items ? picker.index : 0;
  return { view, selected: Math.min(selected, Math.max(view.items.length - 1, 0)) };
}

/** Any change of the text ends a dismissal. */
export function afterEdit(picker: Picker, before: LineEditor, after: LineEditor): Picker {
  return textOf(before) === textOf(after) ? picker : { ...picker, dismissed: undefined };
}

/**
 * `value` in place of the text before the edit point and the rest of the word it is in. A value
 * ending in a space swallows the space that already follows, so `/검|` + ` x` stays one space.
 */
export function complete(editor: LineEditor, value: string): LineEditor {
  const after = editor.chars.slice(editor.cursor);
  const wordEnd = after.findIndex((char) => /\s/.test(char));
  let rest = wordEnd === -1 ? [] : after.slice(wordEnd);
  if (value.endsWith(" ") && rest[0] === " ") rest = rest.slice(1);
  const chars = graphemes(value);
  return {
    chars: [...chars, ...rest],
    cursor: chars.length,
    history: stopBrowsing(editor.history),
  };
}

export interface Picked {
  readonly action: KeyAction;
  readonly picker: Picker;
}

/**
 * The keys an open list takes: ↑/↓ move the selection (wrapping), Tab completes it, Enter runs
 * it or fills it in, Esc dismisses the list. `undefined` leaves the key to the editor, as for
 * every key while only a no-match or usage row shows, so Enter then submits the typed text.
 */
export function pickKey(
  editor: LineEditor,
  picker: Picker,
  list: OpenList,
  key: Key,
  mode: EditMode = NORMAL_EDIT,
): Picked | undefined {
  const edit = (next: LineEditor): KeyAction => ({ kind: "edit", editor: next });
  if (key.escape) return { action: edit(editor), picker: { ...picker, dismissed: textOf(editor) } };
  const { items } = list.view;
  const item: SuggestionItem | undefined = items[list.selected];
  if (item === undefined) return undefined;
  const select = (index: number): Picked => ({
    action: edit(editor),
    picker: { ...picker, items: itemsKey(list.view), index: (index + items.length) % items.length },
  });
  if (key.upArrow) return select(list.selected - 1);
  if (key.downArrow) return select(list.selected + 1);
  if (key.tab) return { action: edit(complete(editor, item.value)), picker };
  if (key.return && !key.shift && !key.meta) {
    const action = item.runs
      ? enter(complete(editor, item.value.trimEnd()), mode)
      : edit(complete(editor, item.value));
    return { action, picker };
  }
  return undefined;
}

export type ListRow =
  | {
      readonly kind: "item";
      readonly selected: boolean;
      /** Padded to the widest label shown, plus the gap before the description. */
      readonly label: string;
      readonly description: string;
    }
  | { readonly kind: "note"; readonly text: string };

const LABEL_GAP = 2;

/**
 * The rows of `list` in at most `space` rows. It shrinks in this order: fewer item rows (at least
 * one) with the `(i/n)` row under them, then the `(i/n)` row alone, then nothing. A no-match or
 * usage row is one row or nothing.
 */
export function listRows(list: OpenList | undefined, space: number): readonly ListRow[] {
  if (list === undefined || space < 1) return [];
  const { items, emptyText } = list.view;
  if (items.length === 0) return [{ kind: "note", text: emptyText }];
  const fits = Math.min(items.length, MAX_ITEM_ROWS);
  const scrolling = fits < items.length || space < fits;
  const shown = scrolling ? Math.min(fits, space - 1) : fits;
  const position: ListRow = { kind: "note", text: `(${list.selected + 1}/${items.length})` };
  if (shown < 1) return [position];
  // The selection stays in the middle of the shown rows where it can, as in pi's select list.
  const first = Math.max(0, Math.min(list.selected - Math.floor(shown / 2), items.length - shown));
  const visible = items.slice(first, first + shown);
  const width = Math.max(...visible.map((item) => Bun.stringWidth(item.label))) + LABEL_GAP;
  const rows = visible.map((item, offset): ListRow => ({
    kind: "item",
    selected: first + offset === list.selected,
    label: item.label + " ".repeat(width - Bun.stringWidth(item.label)),
    description: item.description,
  }));
  return scrolling ? [...rows, position] : rows;
}
