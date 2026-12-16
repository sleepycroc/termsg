import { createContext, use } from "react";
import type { TuiMode } from "../config/tui-mode.ts";

export interface RunControls {
  readonly mode: TuiMode;
  /** Bumped after a width change cleared the terminal; keys the transcript so it prints again. */
  readonly epoch: number;
  /** Empties the live region, lets that frame reach the terminal, then unmounts. */
  readonly close: () => void;
}

export const RunContext = createContext<RunControls | undefined>(undefined);

export function useRun(): RunControls {
  const controls = use(RunContext);
  if (controls === undefined) throw new Error("the app must be rendered by runTerminal");
  return controls;
}
