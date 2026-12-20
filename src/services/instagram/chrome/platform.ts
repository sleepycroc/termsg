/** What the triple detection reads of the machine; tests replace every part. */
export interface PlatformProbe {
  readonly platform: string;
  readonly arch: string;
  /** The musl dynamic loaders under `/lib` (`ld-musl-*.so.1`). */
  muslLoaders(): Promise<readonly string[]>;
  /** What `ldd --version` prints on stdout and stderr; empty when it cannot run. */
  lddVersion(): Promise<string>;
}

async function lddVersion(): Promise<string> {
  try {
    const proc = Bun.spawn(["ldd", "--version"], {
      env: process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    await proc.exited;
    return `${out}\n${err}`;
  } catch {
    return "";
  }
}

export const HOST_PROBE: PlatformProbe = {
  platform: process.platform,
  arch: process.arch,
  async muslLoaders() {
    try {
      return await Array.fromAsync(new Bun.Glob("ld-musl-*.so.1").scan({ cwd: "/lib" }));
    } catch {
      return [];
    }
  },
  lddVersion,
};

async function isMusl(probe: PlatformProbe): Promise<boolean> {
  if ((await probe.muslLoaders()).length > 0) return true;
  return /musl/i.test(await probe.lddVersion());
}

/**
 * The curl-impersonate release triple of this machine (`arm64-macos`, `x86_64-linux-gnu`,
 * `x86_64-linux-musl`, `x86_64-win32`, ...), detected without loading any library.
 */
export async function detectTriple(probe: PlatformProbe = HOST_PROBE): Promise<string> {
  const { platform, arch } = probe;
  const cpu = arch === "x64" ? "x86_64" : arch;
  if (platform === "darwin") return `${cpu}-macos`;
  if (platform === "win32") return `${cpu}-win32`;
  if (platform === "linux") {
    const libc = (await isMusl(probe)) ? "musl" : "gnu";
    return `${cpu === "arm64" ? "aarch64" : cpu}-linux-${libc}`;
  }
  return `${cpu}-${platform}`;
}
