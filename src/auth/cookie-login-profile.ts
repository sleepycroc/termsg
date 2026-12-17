import { readdir, readFile, readlink, rm, stat } from "node:fs/promises";
import { join } from "node:path";

export const LAUNCH_TIMEOUT_MS = 10_000;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/**
 * Whether a browser may still use `profile`: Chromium's `SingletonLock` links to `<host>-<pid>` of
 * the browser holding it; a profile without one counts while a launch could still be starting.
 */
async function inUse(profile: string): Promise<boolean> {
  const lock = await readlink(join(profile, "SingletonLock")).catch(() => undefined);
  if (lock !== undefined) return isRunning(Number(/-(\d+)$/.exec(lock)?.[1] ?? "0"));
  const made = await stat(profile).catch(() => undefined);
  return made !== undefined && Date.now() - made.mtimeMs < LAUNCH_TIMEOUT_MS;
}

/**
 * Ends the processes still naming `profile` once the browser is gone; the random profile path
 * matches only what this login started (Aside's crash handler outlives the browser by seconds).
 */
export async function endLeftovers(profile: string): Promise<void> {
  const pkill = Bun.which("pkill");
  if (pkill === null) return;
  const pattern = `${profile.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/| |$)`;
  await Bun.spawn([pkill, "-KILL", "-f", pattern], { stdio: ["ignore", "ignore", "ignore"] })
    .exited;
}

export async function removeStaleProfiles(parent: string): Promise<void> {
  for (const name of await readdir(parent)) {
    const profile = join(parent, name);
    if (await inUse(profile)) continue;
    await endLeftovers(profile);
    await rm(profile, { recursive: true, force: true });
  }
}

/** The browser websocket from `DevToolsActivePort` (port, then path), once it is complete. */
export async function endpoint(profile: string): Promise<string | undefined> {
  const text = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
  const [port = "", path = ""] = text.split("\n");
  return /^\d+$/.test(port) && path.startsWith("/") ? `ws://127.0.0.1:${port}${path}` : undefined;
}
