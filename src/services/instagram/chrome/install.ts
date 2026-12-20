import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadError, hashError, tripleError } from "./texts.ts";

/** One release asset of a supported triple, pinned twice: the tarball and the library in it. */
export interface TriplePin {
  readonly asset: string;
  readonly tarballSha256: string;
  /** The library's file name inside the tarball. */
  readonly member: string;
  readonly librarySha256: string;
  /** The unversioned name it is installed under, which the `cc` shim links against. */
  readonly fileName: string;
}

export interface Pins {
  readonly version: string;
  /** The release's download URL; each asset name is appended to it. */
  readonly baseUrl: string;
  readonly triples: Readonly<Record<string, TriplePin>>;
}

export interface InstallOptions {
  /** termsg's config directory (`defaultConfigDir`). */
  readonly configDir: string;
  readonly pins: Pins;
  readonly triple: string;
  /** The release tarball's bytes; the default fetches it from GitHub. */
  readonly download?: (url: string) => Promise<Uint8Array>;
  /** `config.curlImpersonateLibrary`: a local library file that replaces only the download. */
  readonly userLibrary?: string | undefined;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120_000;

export const sha256 = (bytes: Uint8Array): string =>
  new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

export const libraryDir = (configDir: string, version: string): string =>
  join(configDir, "lib", `v${version}`);

/** The pin of `triple`, or the unsupported-platform error for any triple without both pins. */
export function pinOf(pins: Pins, triple: string): TriplePin {
  const pin = Object.hasOwn(pins.triples, triple) ? pins.triples[triple] : undefined;
  if (pin === undefined) throw tripleError(triple);
  return pin;
}

async function fetchTarball(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_DOWNLOAD_BYTES) throw new Error(`${length} bytes is too large`);
  const bytes = await response.bytes();
  if (bytes.length > MAX_DOWNLOAD_BYTES) throw new Error(`${bytes.length} bytes is too large`);
  return bytes;
}

const memberName = (path: string): string => path.replace(/^\.\//, "");

/**
 * The library and the LICENSE files at the top of a release tarball, by name; nothing else of it
 * (headers, the static archive, symlinks) is read out.
 */
export async function tarballMembers(
  tarball: Uint8Array,
  member: string,
): Promise<{
  readonly library: Uint8Array | undefined;
  readonly licenses: Map<string, Uint8Array>;
}> {
  const files = await new Bun.Archive(tarball).files();
  let library: Uint8Array | undefined;
  const licenses = new Map<string, Uint8Array>();
  for (const [path, file] of files) {
    const name = memberName(path);
    if (name === member) library = await file.bytes();
    else if (/^LICENSE[\w.-]*$/.test(name)) licenses.set(name, await file.bytes());
  }
  return { library, licenses };
}

async function writeAtomically(path: string, bytes: Uint8Array): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, bytes, { mode: FILE_MODE });
  await chmod(temp, FILE_MODE);
  await rename(temp, path);
}

async function readIfPresent(path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(path));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function downloaded(options: InstallOptions, pin: TriplePin, dir: string): Promise<void> {
  const url = `${options.pins.baseUrl}${pin.asset}`;
  let tarball: Uint8Array;
  try {
    tarball = await (options.download ?? fetchTarball)(url);
  } catch (error) {
    throw downloadError(error instanceof Error ? error.message : String(error), { cause: error });
  }
  if (sha256(tarball) !== pin.tarballSha256) throw hashError(pin.asset);
  const { library, licenses } = await tarballMembers(tarball, pin.member);
  if (library === undefined) throw downloadError(`${pin.member} is not in ${pin.asset}`);
  if (sha256(library) !== pin.librarySha256) throw hashError(`${pin.asset}/${pin.member}`);
  for (const [name, bytes] of licenses) await writeAtomically(join(dir, name), bytes);
  await writeAtomically(join(dir, pin.fileName), library);
}

async function copied(userLibrary: string, pin: TriplePin, dir: string): Promise<void> {
  const bytes = await readIfPresent(userLibrary);
  if (bytes === undefined || sha256(bytes) !== pin.librarySha256) throw hashError(userLibrary);
  await writeAtomically(join(dir, pin.fileName), bytes);
}

/**
 * The verified library of this machine's triple under `<configDir>/lib/v<version>/`, installed
 * first when missing: from `userLibrary` when set, else from the release tarball (its digest
 * checked before anything is extracted, then only the library and LICENSE files, the library's
 * own hash checked before it is written). The installed file is hashed again on every call, and a
 * changed file is an error, never replaced silently. Nothing is ever updated automatically.
 */
export async function installedLibrary(options: InstallOptions): Promise<string> {
  const pin = pinOf(options.pins, options.triple);
  const dir = libraryDir(options.configDir, options.pins.version);
  const path = join(dir, pin.fileName);
  const present = await readIfPresent(path);
  if (present !== undefined) {
    if (sha256(present) !== pin.librarySha256) throw hashError(path);
    return path;
  }
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  if (options.userLibrary === undefined) await downloaded(options, pin, dir);
  else await copied(options.userLibrary, pin, dir);
  const written = await readIfPresent(path);
  if (written === undefined || sha256(written) !== pin.librarySha256) throw hashError(path);
  return path;
}
