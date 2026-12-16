import { createContext, use } from "react";

export interface RegularControls {
  /** Bumped after a width change cleared the terminal; keys the transcript so it prints again. */
  readonly epoch: number;
  /** Empties the live region, lets that frame reach the terminal, then unmounts. */
  readonly close: () => void;
}

export const RegularContext = createContext<RegularControls | undefined>(undefined);

export function useRegular(): RegularControls {
  const controls = use(RegularContext);
  if (controls === undefined) throw new Error("the app must be rendered by runRegular");
  return controls;
}
