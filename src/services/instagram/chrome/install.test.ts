import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { installedLibrary, libraryDir, sha256, type InstallOptions, type Pins } from "./install.ts";

const LIBRARY = new TextEncoder().encode("a pretend libcurl-impersonate");
const MEMBER = "libcurl-impersonate.4.8.0.dylib";
const TRIPLE = "arm64-macos";

/** A release tarball shaped like the real one: the library beside headers, a static archive and notices. */
async function tarball(library: Uint8Array = LIBRARY): Promise<Uint8Array> {
  return new Bun.Archive(
    {
      [`./${MEMBER}`]: library,
      "./libcurl-impersonate.a": "static archive",
      "./include/curl/curl.h": "/* header */",
      "./LICENSE": "MIT",
      "./LICENSE_CURL": "curl license",
    },
    { compress: "gzip" },
  ).bytes();
}

const pinsFor = (tar: Uint8Array, library: Uint8Array = LIBRARY): Pins => ({
  version: "2.4.2",
  baseUrl: "https://github.invalid/release/",
  triples: {
    [TRIPLE]: {
      asset: "libcurl-impersonate-v2.4.2.arm64-macos.tar.gz",
      tarballSha256: sha256(tar),
      member: MEMBER,
      librarySha256: sha256(library),
      fileName: "libcurl-impersonate.dylib",
    },
  },
});

let dirs: string[] = [];

async function setup(options: { tar?: Uint8Array; pins?: Pins } = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "termsg-curl-"));
  dirs.push(configDir);
  const tar = options.tar ?? (await tarball());
  const downloads: string[] = [];
  const install: InstallOptions = {
    configDir,
    pins: options.pins ?? pinsFor(tar),
    triple: TRIPLE,
    download: async (url) => {
      downloads.push(url);
      return tar;
    },
  };
  return { configDir, install, downloads, dir: libraryDir(configDir, "2.4.2") };
}

const listing = async (dir: string) =>
  (await readdir(dir).catch(() => [])).toSorted((a, b) => a.localeCompare(b));

afterEach(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
  dirs = [];
});

describe("installing the pinned library", () => {
  test("writes only the library, under its unversioned name, and the LICENSE files", async () => {
    const s = await setup();
    const path = await installedLibrary(s.install);

    expect(path).toBe(join(s.configDir, "lib", "v2.4.2", "libcurl-impersonate.dylib"));
    expect(await listing(s.dir)).toEqual(["libcurl-impersonate.dylib", "LICENSE", "LICENSE_CURL"]);
    expect(await Bun.file(path).bytes()).toEqual(LIBRARY);
    expect(s.downloads).toEqual([
      "https://github.invalid/release/libcurl-impersonate-v2.4.2.arm64-macos.tar.gz",
    ]);
  });

  test("checks the tarball digest before extracting anything", async () => {
    const s = await setup({ pins: pinsFor(await tarball(new Uint8Array([1, 2, 3]))) });

    expect(await rejection(installedLibrary(s.install))).toMatchObject({
      kind: "unavailable",
      message:
        "인스타 네트워크 모듈 파일이 고정된 해시와 달라요 (libcurl-impersonate-v2.4.2.arm64-macos.tar.gz)",
    });
    expect(await listing(s.dir)).toEqual([]);
  });

  test("checks the library's own hash before writing it", async () => {
    const tar = await tarball();
    const s = await setup({ tar, pins: pinsFor(tar, new Uint8Array([9])) });

    expect(await rejection(installedLibrary(s.install))).toMatchObject({
      message: `인스타 네트워크 모듈 파일이 고정된 해시와 달라요 (libcurl-impersonate-v2.4.2.arm64-macos.tar.gz/${MEMBER})`,
    });
    expect(await listing(s.dir)).toEqual([]);
  });

  test("hashes the installed file on every load and never replaces a changed one", async () => {
    const s = await setup();
    const path = await installedLibrary(s.install);
    expect(await installedLibrary(s.install)).toBe(path);
    expect(s.downloads).toHaveLength(1);

    await writeFile(path, "tampered");
    expect(await rejection(installedLibrary(s.install))).toMatchObject({
      kind: "unavailable",
      message: `인스타 네트워크 모듈 파일이 고정된 해시와 달라요 (${path})`,
    });
    expect(s.downloads).toHaveLength(1);
  });

  test("writes the library through a temporary file: a failed write leaves nothing at the final path", async () => {
    const s = await setup();
    const final = join(s.dir, "libcurl-impersonate.dylib");
    await mkdir(`${final}.${process.pid}.tmp`, { recursive: true });

    expect(await rejection(installedLibrary(s.install))).toBeInstanceOf(Error);
    expect(await Bun.file(final).exists()).toBe(false);
  });

  test("a failed download names its reason", async () => {
    const s = await setup();
    const install = { ...s.install, download: () => Promise.reject(new Error("HTTP 503")) };

    expect(await rejection(installedLibrary(install))).toMatchObject({
      kind: "unavailable",
      message: "인스타 네트워크 모듈을 받지 못했어요: HTTP 503",
    });
  });

  test.each(["x86_64-linux-musl", "x86_64-win32", "x86_64-macos"])(
    "refuses %s, which has no pins",
    async (triple) => {
      const s = await setup();

      expect(await rejection(installedLibrary({ ...s.install, triple }))).toMatchObject({
        kind: "unavailable",
        message: `이 기기에서는 인스타 크롬 네트워크를 쓸 수 없어요 (${triple})`,
      });
      expect(s.downloads).toEqual([]);
    },
  );
});

describe("config.curlImpersonateLibrary", () => {
  test("copies a file with the pinned hash in place of the download", async () => {
    const s = await setup();
    const own = join(s.configDir, "own.dylib");
    await writeFile(own, LIBRARY);

    const path = await installedLibrary({ ...s.install, userLibrary: own });
    expect(await Bun.file(path).bytes()).toEqual(LIBRARY);
    expect(s.downloads).toEqual([]);
  });

  test("refuses a file whose hash differs, and an unpinned triple even with the key", async () => {
    const s = await setup();
    const own = join(s.configDir, "own.dylib");
    await writeFile(own, "something else");

    expect(await rejection(installedLibrary({ ...s.install, userLibrary: own }))).toMatchObject({
      message: `인스타 네트워크 모듈 파일이 고정된 해시와 달라요 (${own})`,
    });
    expect(await listing(s.dir)).toEqual([]);
    expect(
      await rejection(
        installedLibrary({ ...s.install, userLibrary: own, triple: "aarch64-linux-gnu" }),
      ),
    ).toMatchObject({
      message: "이 기기에서는 인스타 크롬 네트워크를 쓸 수 없어요 (aarch64-linux-gnu)",
    });
  });
});
