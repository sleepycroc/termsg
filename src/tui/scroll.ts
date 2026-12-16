import type { Key } from "ink";

const LINE_STEP = 3;

export interface Scroll {
  /** The `Screen.id` this scroll belongs to; another id starts a fresh scroll. */
  readonly screenId: number;
  readonly top: number;
  /** Pinned to the newest rows, so arriving messages stay in view. */
  readonly follow: boolean;
  /** Body items when following stopped; later items count as new. */
  readonly itemsSeen: number;
}

export interface BodyFrame {
  readonly rowCount: number;
  readonly height: number;
  readonly items: number;
}

export function freshScroll(screenId: number, follow: boolean): Scroll {
  return { screenId, top: 0, follow, itemsSeen: 0 };
}

const maxTop = (frame: BodyFrame): number => Math.max(0, frame.rowCount - frame.height);

export function visibleTop(scroll: Scroll, frame: BodyFrame): number {
  return scroll.follow ? maxTop(frame) : Math.min(scroll.top, maxTop(frame));
}

/** Scrolls by `delta` rows; reaching the end going down resumes following. */
export function scrollBy(scroll: Scroll, delta: number, frame: BodyFrame): Scroll {
  const top = Math.min(Math.max(visibleTop(scroll, frame) + delta, 0), maxTop(frame));
  if (delta > 0 && top === maxTop(frame)) return { ...scroll, top, follow: true };
  return {
    ...scroll,
    top,
    follow: false,
    itemsSeen: scroll.follow ? frame.items : scroll.itemsSeen,
  };
}

export function unseenItems(scroll: Scroll, items: number): number {
  return scroll.follow ? 0 : Math.max(0, items - scroll.itemsSeen);
}

export function scrollDelta(key: Key, height: number): number | undefined {
  if (key.pageUp) return -height;
  if (key.pageDown) return height;
  if (key.upArrow) return -LINE_STEP;
  if (key.downArrow) return LINE_STEP;
  return undefined;
}
