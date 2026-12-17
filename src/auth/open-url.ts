/**
 * The command that opens a URL in the owner's browser: `TERMSG_BROWSER` (split on spaces, the URL
 * appended as its last argument) when set, else the platform's opener.
 */
export function browserCommand(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): readonly string[] {
  const custom = env["TERMSG_BROWSER"]?.trim() ?? "";
  if (custom !== "") return custom.split(/\s+/);
  if (platform === "darwin") return ["open"];
  // `start` takes its first quoted argument as a window title, hence the empty one.
  if (platform === "win32") return ["cmd", "/c", "start", ""];
  return ["xdg-open"];
}

/** Runs the browser command on `url`; rejects when it cannot start or exits with a failure. */
export async function openInBrowser(
  url: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const command = [...browserCommand(env, platform), url];
  const proc = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const code = await proc.exited;
  if (code !== 0) throw new Error(`${command[0] ?? "the browser"} exited with ${code}`);
}
