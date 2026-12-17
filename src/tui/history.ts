/** Submitted inputs kept for recall; the oldest is dropped past this many. */
export const HISTORY_LIMIT = 100;

/** Earlier submitted inputs (oldest first, line breaks kept) and where ↑/↓ stand in them. */
export interface History {
  readonly entries: readonly string[];
  /** Index into `entries` while browsing, `-1` when the editor shows the draft. */
  readonly index: number;
  /** What was in the editor before browsing started; ↓ past the newest entry restores it. */
  readonly draft: string;
}

export const emptyHistory: History = { entries: [], index: -1, draft: "" };

export function isBrowsing(history: History): boolean {
  return history.index >= 0;
}

/** Any edit ends browsing: the edited text is the draft, and ↑ starts again from the newest. */
export function stopBrowsing(history: History): History {
  return { ...history, index: -1, draft: "" };
}

/** Stores one submitted input trimmed; a duplicate moves to the newest place, empty ones are skipped. */
export function remember(history: History, line: string): History {
  const entry = line.trim();
  if (entry === "") return stopBrowsing(history);
  const others = history.entries.filter((existing) => existing !== entry);
  return { entries: [...others, entry].slice(-HISTORY_LIMIT), index: -1, draft: "" };
}

export interface Recall {
  readonly history: History;
  /** The text the editor shows after the move. */
  readonly text: string;
}

/** The previous entry, or `undefined` when there is none to go back to (also at the oldest). */
export function older(history: History, current: string): Recall | undefined {
  if (history.entries.length === 0 || history.index === 0) return undefined;
  const index = isBrowsing(history) ? history.index - 1 : history.entries.length - 1;
  const draft = isBrowsing(history) ? history.draft : current;
  return { history: { ...history, index, draft }, text: history.entries[index] ?? "" };
}

/** The next entry; past the newest one the draft returns. `undefined` when not browsing. */
export function newer(history: History): Recall | undefined {
  if (!isBrowsing(history)) return undefined;
  const index = history.index + 1;
  if (index < history.entries.length) {
    return { history: { ...history, index }, text: history.entries[index] ?? "" };
  }
  return { history: stopBrowsing(history), text: history.draft };
}
