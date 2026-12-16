import { AdapterError } from "../../core/errors.ts";

export interface RunResult {
  readonly exitCode: number;
  readonly stderr: string;
}

export type Runner = (argv: readonly string[]) => Promise<RunResult>;

/**
 * Builds an `osascript` command whose script reads its inputs from `argv`.
 * `--` ends option parsing, so values that start with `-` stay arguments.
 */
export function osascriptArgv(script: readonly string[], args: readonly string[]): string[] {
  return ["osascript", ...script.flatMap((line) => ["-e", line]), "--", ...args];
}

export const SEND_SCRIPT = [
  "on run argv",
  'tell application "Messages" to send (item 1 of argv) to chat id (item 2 of argv)',
  "end run",
] as const;

export function sendArgv(text: string, chatGuid: string): string[] {
  return osascriptArgv(SEND_SCRIPT, [text, chatGuid]);
}

/** AppleScript "Not authorized to send Apple events" (Automation permission). */
const NOT_AUTHORIZED = "-1743";

export const AUTOMATION_SETTINGS =
  "System Settings > Privacy & Security > Automation > (your terminal) > Messages";

export async function sendViaMessages(run: Runner, text: string, chatGuid: string): Promise<void> {
  const result = await run(sendArgv(text, chatGuid));
  if (result.exitCode === 0) return;
  const detail = result.stderr.trim();
  if (detail.includes(NOT_AUTHORIZED)) {
    throw new AdapterError(
      "permission",
      `Messages refused automation; allow it in ${AUTOMATION_SETTINGS}`,
    );
  }
  throw new AdapterError("not_sent", `Messages could not send: ${detail}`);
}

export const spawnRunner: Runner = async (argv) => {
  const proc = Bun.spawn([...argv], { stdout: "ignore", stderr: "pipe" });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  return { exitCode, stderr };
};
