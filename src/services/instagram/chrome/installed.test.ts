import { describe, expect, test } from "bun:test";
import { basename } from "node:path";
import { pinOf, sha256 } from "./install.ts";
import { CURL_IMPERSONATE } from "./pins.ts";
import { detectTriple } from "./platform.ts";
import { realLibrary } from "./real-library.test-support.ts";

const library = await realLibrary();

describe.skipIf(library === undefined)("the library the CI step installed", () => {
  test("is this machine's pinned library, byte for byte", async () => {
    const pin = pinOf(CURL_IMPERSONATE, await detectTriple());

    expect(basename(library ?? "")).toBe(pin.fileName);
    expect(sha256(await Bun.file(library ?? "").bytes())).toBe(pin.librarySha256);
  });
});
