import type { InputProblem } from "./input.ts";
import type { Notice } from "./navigation.ts";
import { assertNever } from "./types.ts";

/** The notice a line that is not valid input prints. */
export function problemNotice(problem: InputProblem): Notice {
  switch (problem.kind) {
    case "unknownCommand":
      return { code: "unknownCommand", command: problem.command };
    case "unknownService":
      return { code: "unknownService", word: problem.word };
    case "missingQuery":
    case "missingService":
    case "multilineCommand":
    case "badCount":
      return { code: problem.kind };
    default:
      return assertNever(problem);
  }
}
