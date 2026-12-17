import { Box, Text } from "ink";
import { bottomBorder, topBorder, type InputLayout, type TerminalSize } from "./layout.ts";
import type { ListRow } from "./picker.ts";
import { COLORS } from "./theme.ts";

export interface LiveProps {
  readonly width: number;
  /** What a login shows, above the top border; rows already fit `width` and are never wrapped. */
  readonly step: readonly string[];
  readonly input: InputLayout;
  readonly status: string | undefined;
  readonly footer: readonly [string, string];
  /** Entries added below a fullscreen viewport scrolled up. */
  readonly unseen: number;
  /** The suggestion list between the bottom border and the footer. */
  readonly list: readonly ListRow[];
}

/** Rows of the live region above the first editor row besides a step: a blank line and the top border. */
export const ROWS_ABOVE_INPUT = 2;
/** Rows below the last editor row: the bottom border and the two footer lines. */
export const ROWS_BELOW_INPUT = 3;
/** Rows of the live region besides the editor rows. */
export const LIVE_ROWS = ROWS_ABOVE_INPUT + ROWS_BELOW_INPUT;

/**
 * The editor grows with its text up to this many rows besides the `listRows` suggestion rows, so
 * the live region is at most one row shorter than the terminal: in regular mode, Ink clears the
 * whole screen once its output reaches the terminal height, and in fullscreen mode one transcript
 * row stays in view.
 */
export const maxInputRows = (size: TerminalSize, listRows = 0): number =>
  Math.max(1, size.rows - LIVE_ROWS - 1 - listRows);

/** Ink drops an empty `<Text>` from the layout, so a blank row holds a space. */
const shown = (text: string): string => (text === "" ? " " : text);

function SuggestionRow({ row }: { readonly row: ListRow }) {
  if (row.kind === "note") {
    return (
      <Text color={COLORS.muted} wrap="truncate">
        {`  ${row.text}`}
      </Text>
    );
  }
  return (
    <Text wrap="truncate">
      <Text color={row.selected ? COLORS.accent : COLORS.text}>
        {row.selected ? "→ " : "  "}
        {row.label}
      </Text>
      <Text color={COLORS.muted}>{row.description}</Text>
    </Text>
  );
}

export function Live({ width, step, input, status, footer, unseen, list }: LiveProps) {
  return (
    <Box flexDirection="column" width={width} marginTop={ROWS_ABOVE_INPUT - 1}>
      {step.map((row, index) => (
        <Text key={`step-${index}`} color={COLORS.text} wrap="truncate">
          {shown(row)}
        </Text>
      ))}
      <Text color={COLORS.border} wrap="truncate">
        {topBorder(width, status, input.above)}
      </Text>
      {input.rows.map((row, index) => (
        <Text key={index} color={COLORS.text} wrap="truncate">
          <Text bold>{row.prompt}</Text>
          {shown(row.text)}
        </Text>
      ))}
      <Text color={COLORS.border} wrap="truncate">
        {bottomBorder(width, input.below, unseen)}
      </Text>
      {list.map((row, index) => (
        <SuggestionRow key={index} row={row} />
      ))}
      {footer.map((line, index) => (
        <Text key={index} color={COLORS.dim} wrap="truncate">
          {shown(line)}
        </Text>
      ))}
    </Box>
  );
}
