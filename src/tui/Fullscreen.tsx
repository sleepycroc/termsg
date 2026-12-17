import { Box, Text, type Key } from "ink";
import { useMemo, useState } from "react";
import { RowText } from "./Entry.tsx";
import type { TerminalSize } from "./layout.ts";
import { LIVE_ROWS } from "./Live.tsx";
import { transcriptRows, type Row } from "./rows.ts";
import type { TranscriptEntry } from "./transcript.ts";
import { following, pageDelta, scrollBy, unseenEntries, visibleTop } from "./viewport.ts";
import { fit } from "./wrap.ts";

export const TOO_SMALL = "창이 너무 작아요";
const MIN_COLUMNS = 20;

/** Too small for one viewport row above one editor row and the rest of the live region. */
export const tooSmall = (size: TerminalSize): boolean =>
  size.columns < MIN_COLUMNS || size.rows < LIVE_ROWS + 2;

export const viewportHeight = (size: TerminalSize, inputRows: number): number =>
  size.rows - LIVE_ROWS - inputRows;

export interface Viewport {
  readonly rows: readonly Row[];
  readonly unseen: number;
  /** Scrolls for PageUp/PageDown and reports whether the key was one of them. */
  page(key: Key): boolean;
  toNewest(): void;
}

/**
 * The transcript rows in view: `height` rows sliced from every entry at `width`, following the
 * newest ones until the user pages up. In regular mode (`enabled` false) it shows nothing.
 */
export function useViewport(
  entries: readonly TranscriptEntry[],
  width: number,
  height: number,
  enabled: boolean,
): Viewport {
  const rows = useMemo(
    () => (enabled ? transcriptRows(entries, width) : []),
    [enabled, entries, width],
  );
  const [scroll, setScroll] = useState(following);
  const extent = { rows: rows.length, height, entries: entries.length };
  const top = visibleTop(scroll, extent);
  return {
    rows: rows.slice(top, top + height),
    unseen: unseenEntries(scroll, entries.length),
    page(key) {
      const delta = enabled ? pageDelta(key, height) : undefined;
      if (delta === undefined) return false;
      setScroll((previous) => scrollBy(previous, delta, extent));
      return true;
    },
    toNewest: () => setScroll(following),
  };
}

export function ViewportRows({
  rows,
  width,
  height,
}: {
  readonly rows: readonly Row[];
  readonly width: number;
  readonly height: number;
}) {
  return (
    <Box flexDirection="column" width={width} height={height} flexShrink={0}>
      {rows.map((row, index) => (
        <RowText key={index} row={row} width={width} />
      ))}
    </Box>
  );
}

export function TooSmall({ columns }: { readonly columns: number }) {
  return <Text wrap="truncate">{fit(TOO_SMALL, columns)}</Text>;
}
