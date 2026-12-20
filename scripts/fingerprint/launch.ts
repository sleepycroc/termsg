import { lstat, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const ASIDE = "/Applications/Aside.app/Contents/MacOS/Aside";

/** The owner's Aside support directory: his updater state and crash database live here. */
export const OWNER_ASIDE = join(homedir(), "Library/Application Support/Aside");

/**
 * The `sandbox-exec` profile every headless Aside runs under. A browser wakes its updater through
 * launchd by looking up the updater's Mach services (`at.studio.AsideUpdater.update`,
 * `at.studio.AsideUpdater.update-internal.<version>`, the privileged helper, Keystone; read from
 * the browser framework, the updater binary and `~/Library/LaunchAgents`), and that launchd-started
 * updater ignores the browser's resolver rules. Denying those lookups keeps it asleep. Refused the
 * lookup, the browser starts the updater itself (`AsideUpdater --server`, seen in the unified log as
 * a sandboxed child), so executing anything under the owner's Aside directory is denied too. Outbound
 * network is denied except to localhost, and nothing may be written under the owner's Aside directory.
 */
export const SANDBOX_PROFILE = `(version 1)
(allow default)
(deny mach-lookup
  (global-name-regex #"^at\\.studio\\.AsideUpdater")
  (global-name-regex #"^at\\.studio\\.AsideKeystone")
  (global-name-regex #"^at\\.studio\\.AsideBrowser\\.UpdaterPrivilegedHelper"))
(deny process-exec (subpath "${OWNER_ASIDE}"))
(deny network-outbound)
(allow network-outbound (remote ip "localhost:*"))
(deny file-write* (subpath "${OWNER_ASIDE}"))
`;

/** The owner's launch rules for any headless browser (#88 D13): never visible, never his profile. */
export const launchArgs = (profile: string): string[] => [
  "--headless=new",
  `--user-data-dir=${profile}`,
  "--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost",
  "--disable-background-networking",
  "--ignore-certificate-errors",
  "--no-first-run",
  "--no-default-browser-check",
  "--remote-debugging-port=0",
  "about:blank",
];

/**
 * Headless Aside on `profile`, contained: `sandbox-exec` execs Aside itself, so the PID is the
 * browser's. Chrome's own helper sandbox cannot start inside another one (`forbidden-sandbox-reinit`
 * kills every helper), so it runs with `--no-sandbox`: the outer profile is the containment, and it
 * changes nothing on the wire. Crashpad's database goes inside the profile and nothing is uploaded.
 */
export const launchContainedAside = (profile: string) =>
  Bun.spawn(
    ["/usr/bin/sandbox-exec", "-p", SANDBOX_PROFILE, ASIDE, "--no-sandbox", ...launchArgs(profile)],
    {
      env: {
        ...process.env,
        CHROME_HEADLESS: "1",
        BREAKPAD_DUMP_LOCATION: join(profile, "crashpad"),
      },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    },
  );

/** The owner's files a run must never change, read with `stat` only. */
const WATCHED = [
  join(OWNER_ASIDE, "AsideUpdater/updater_history.jsonl"),
  join(OWNER_ASIDE, "AsideUpdater/updater.log"),
  join(OWNER_ASIDE, "AsideUpdater/prefs.json"),
];
const CRASHPAD = join(OWNER_ASIDE, "Crashpad");

type Snapshot = Map<string, string>;

async function stamp(path: string): Promise<string> {
  try {
    const info = await lstat(path);
    return `${info.size}:${info.mtimeMs}`;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "absent";
    throw error;
  }
}

/** Size and mtime of each watched file and of everything under the owner's Crashpad, read-only. */
export async function ownerSnapshot(): Promise<Snapshot> {
  const crashpad = await readdir(CRASHPAD, { recursive: true }).catch(() => []);
  const paths = [...WATCHED, CRASHPAD, ...crashpad.map((entry) => join(CRASHPAD, entry))];
  return new Map(await Promise.all(paths.map(async (path) => [path, await stamp(path)] as const)));
}

/** Every owner path whose size or mtime differs between two snapshots, or that came or went. */
export function ownerChanges(before: Snapshot, after: Snapshot): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path)).toSorted();
}

/** Runs `work` and throws, naming each path, when it changed any of the owner's watched files. */
export async function guarded<T>(work: () => Promise<T>): Promise<T> {
  const before = await ownerSnapshot();
  const result = await work();
  const changed = ownerChanges(before, await ownerSnapshot());
  if (changed.length > 0) {
    throw new Error(`a headless Aside run changed the owner's files: ${changed.join(", ")}`);
  }
  return result;
}
