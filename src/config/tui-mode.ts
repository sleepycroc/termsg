/**
 * How the terminal UI draws, as in omo: `regular` keeps the transcript on the main screen with
 * the terminal's own scrollback; `fullscreen` runs in the alternate screen with the transcript
 * scrolling in a viewport above the editor.
 */
export const TUI_MODES = ["regular", "fullscreen"] as const;
export type TuiMode = (typeof TUI_MODES)[number];

export const DEFAULT_TUI_MODE: TuiMode = "regular";

export function parseTuiMode(value: unknown): TuiMode | undefined {
  return TUI_MODES.find((mode) => mode === value);
}
