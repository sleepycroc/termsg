import type { Key } from "ink";

export interface Scroll {
  /** First row shown while not following. */
  readonly top: number;
  /** Pinned to the newest rows, so new entries come into view. */
  readonly follow: boolean;
  /** Entries there were when following stopped; later ones count as new. */
  readonly seen: number;
}

export interface Extent {
  readonly rows: number;
  readonly height: number;
  readonly entries: number;
}

export const following: Scroll = { top: 0, follow: true, seen: 0 };

const maxTop = (extent: Extent): number => Math.max(0, extent.rows - extent.height);

export function visibleTop(scroll: Scroll, extent: Extent): number {
  return scroll.follow ? maxTop(extent) : Math.min(scroll.top, maxTop(extent));
}

/** Moves by `delta` rows; reaching the newest rows going down follows them again. */
export function scrollBy(scroll: Scroll, delta: number, extent: Extent): Scroll {
  const top = Math.min(Math.max(visibleTop(scroll, extent) + delta, 0), maxTop(extent));
  if (delta > 0 && top === maxTop(extent)) return following;
  return { top, follow: false, seen: scroll.follow ? extent.entries : scroll.seen };
}

export function unseenEntries(scroll: Scroll, entries: number): number {
  return scroll.follow ? 0 : Math.max(0, entries - scroll.seen);
}

/** PageUp and PageDown move by a viewport; ↑/↓ belong to the editor's history. */
export function pageDelta(key: Key, height: number): number | undefined {
  if (key.pageUp) return -height;
  if (key.pageDown) return height;
  return undefined;
}
