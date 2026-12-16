import { Box, Text } from "ink";
import { entryRows, type Row } from "./rows.ts";
import type { TranscriptEntry } from "./transcript.ts";

/** One transcript row, `width` columns wide; Ink drops an empty `<Text>`, so a blank row holds a space. */
export function RowText({ row, width }: { readonly row: Row; readonly width: number }) {
  const used = row.spans.reduce((sum, span) => sum + Bun.stringWidth(span.text), 0);
  const background = row.background === undefined ? {} : { backgroundColor: row.background };
  const fill = row.background === undefined ? (used === 0 ? 1 : 0) : Math.max(width - used, 0);
  return (
    <Text wrap="truncate" {...background}>
      {row.spans.map((span, index) => (
        <Text key={index} color={span.color} bold={span.bold} {...background}>
          {span.text}
        </Text>
      ))}
      {" ".repeat(fill)}
    </Text>
  );
}

/** One transcript entry, `width` columns wide; printed once above the live region. */
export function Entry({
  entry,
  width,
}: {
  readonly entry: TranscriptEntry;
  readonly width: number;
}) {
  return (
    <Box flexDirection="column" width={width}>
      {entryRows(entry, width).map((row, index) => (
        <RowText key={index} row={row} width={width} />
      ))}
    </Box>
  );
}
