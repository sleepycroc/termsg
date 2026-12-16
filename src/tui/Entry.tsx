import { Box, Text } from "ink";
import pkg from "../../package.json" with { type: "json" };
import { assertNever } from "../core/types.ts";
import type { Tone } from "./lines.ts";
import { COLORS } from "./theme.ts";
import type { TranscriptEntry } from "./transcript.ts";

export const HINTS = ["/ 명령", "/도움 도움말", "//text 슬래시로 시작하는 메시지", "Ctrl+C 종료"];

const TONES = {
  plain: { color: COLORS.text },
  bold: { color: COLORS.text, bold: true },
  dim: { color: COLORS.dim },
  muted: { color: COLORS.muted },
  error: { color: COLORS.error },
} as const satisfies Record<Tone, object>;

/** One transcript entry, `width` columns wide; printed once above the live region. */
export function Entry({
  entry,
  width,
}: {
  readonly entry: TranscriptEntry;
  readonly width: number;
}) {
  switch (entry.kind) {
    case "intro":
      return (
        <Box flexDirection="column" width={width} marginTop={1}>
          <Text>
            <Text color={COLORS.accent} bold>
              termsg
            </Text>
            <Text color={COLORS.dim}> {pkg.version}</Text>
          </Text>
          <Text color={COLORS.muted}>{HINTS.join(" · ")}</Text>
        </Box>
      );
    case "user":
      return (
        <Box
          width={width}
          marginTop={1}
          paddingY={1}
          paddingLeft={1}
          backgroundColor={COLORS.userMessageBg}
        >
          <Text color={COLORS.userMessageText}>{entry.text}</Text>
        </Box>
      );
    case "output":
      return (
        <Box flexDirection="column" width={width} marginTop={1}>
          {entry.lines.map((line, index) => (
            <Text key={index} {...TONES[line.tone]}>
              {line.text}
            </Text>
          ))}
        </Box>
      );
    default:
      return assertNever(entry);
  }
}
