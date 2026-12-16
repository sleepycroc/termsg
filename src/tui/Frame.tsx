import { Box, Text } from "ink";
import type { InputLayout, TerminalSize } from "./layout.ts";
import type { LineText } from "./lines.ts";
import { fit } from "./wrap.ts";

export const TOO_SMALL = "창이 너무 작아요";

export interface FrameProps {
  readonly size: TerminalSize;
  readonly title: string;
  /** Exactly the body rows in view, each already no wider than the terminal. */
  readonly body: readonly LineText[];
  readonly bodyHeight: number;
  readonly status: string;
  readonly input: InputLayout;
}

/** Ink drops an empty `<Text>` from the layout, so blank rows hold a space. */
const shown = (text: string): string => (text === "" ? " " : text);

export function FullFrame({ size, title, body, bodyHeight, status, input }: FrameProps) {
  return (
    <Box flexDirection="column" width={size.columns} height={size.rows}>
      <Text bold wrap="truncate">
        {shown(fit(title, size.columns))}
      </Text>
      <Box flexDirection="column" height={bodyHeight} flexShrink={0}>
        {body.map((row, index) => (
          <Text key={index} dimColor={row.tone === "dim"} wrap="truncate">
            {shown(row.text)}
          </Text>
        ))}
      </Box>
      <Text dimColor wrap="truncate">
        {shown(status)}
      </Text>
      <Box
        borderStyle="round"
        paddingX={1}
        flexDirection="column"
        height={input.rows.length + 2}
        flexShrink={0}
      >
        {input.rows.map((row, index) => (
          <Text key={index} wrap="truncate">
            <Text bold>{row.prompt}</Text>
            {row.text}
          </Text>
        ))}
      </Box>
    </Box>
  );
}

export function TooSmall({ size }: { readonly size: TerminalSize }) {
  return <Text wrap="truncate">{fit(TOO_SMALL, size.columns)}</Text>;
}
