import { Box, Text } from "ink";
import { bottomBorder, topBorder, type InputLayout, type TerminalSize } from "./layout.ts";
import { COLORS } from "./theme.ts";

export interface LiveProps {
  readonly width: number;
  readonly input: InputLayout;
  readonly status: string | undefined;
  readonly footer: readonly [string, string];
  /** Entries added below a fullscreen viewport scrolled up. */
  readonly unseen: number;
}

/** Rows of the live region above the first editor row: one blank line and the top border. */
export const ROWS_ABOVE_INPUT = 2;
/** Rows below the last editor row: the bottom border and the two footer lines. */
export const ROWS_BELOW_INPUT = 3;
/** Rows of the live region besides the editor rows. */
export const LIVE_ROWS = ROWS_ABOVE_INPUT + ROWS_BELOW_INPUT;

/**
 * The editor grows with its text up to this many rows, so the live region is at most one row
 * shorter than the terminal: in regular mode, Ink clears the whole screen once its output
 * reaches the terminal height, and in fullscreen mode one transcript row stays in view.
 */
export const maxInputRows = (size: TerminalSize): number => Math.max(1, size.rows - LIVE_ROWS - 1);

/** Ink drops an empty `<Text>` from the layout, so a blank row holds a space. */
const shown = (text: string): string => (text === "" ? " " : text);

export function Live({ width, input, status, footer, unseen }: LiveProps) {
  return (
    <Box flexDirection="column" width={width} marginTop={ROWS_ABOVE_INPUT - 1}>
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
      {footer.map((line, index) => (
        <Text key={index} color={COLORS.dim} wrap="truncate">
          {shown(line)}
        </Text>
      ))}
    </Box>
  );
}
