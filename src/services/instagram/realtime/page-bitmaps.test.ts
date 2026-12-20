import { describe, expect, test } from "bun:test";
import { PAGE, slidePage } from "../web/slide-fixtures.test-support.ts";
import { compressedBitmap, pageBitmaps } from "./page-bitmaps.ts";
import { htmlScripts } from "./page-parse.ts";

const sjs = (...require: unknown[]) => JSON.stringify({ require });
const handle = (...items: unknown[]) => ["ScheduledServerJS", "handle", null, items];
const define = (name: string, id: number) => [name, [], {}, id];
const bootloader = (...items: unknown[]) => ["Bootloader", "handlePayload", [], items];
const resources = {
  one: { c: 1, p: ":3,7" },
  two: { c: 2, p: ":11" },
  none: { c: 0, p: ":13" },
  unset: { p: ":17" },
};

describe("the compressed bitmap", () => {
  // {2,3,5}: bits 0 0 1 1 0 1 -> first value 0, runs 2,2,1,1 as Elias-gamma 010 010 1 1
  // -> 001001011, padded 001001|011000 -> 9 and 24 -> "9o".
  test("hand-built vector 1: indexes 2, 3 and 5 are 9o", () => {
    expect(compressedBitmap([2, 3, 5])).toBe("9o");
  });

  // {1..40}: bits 0 then forty 1s -> 0, run 1 as 1, run 40 as 00000101000
  // -> 0100000101000, padded 010000|010100|000000 -> 16, 20, 0 -> "gk0".
  test("hand-built vector 2: indexes 1 to 40 are gk0", () => {
    expect(compressedBitmap(Array.from({ length: 40 }, (_, at) => at + 1))).toBe("gk0");
  });

  test("reads each 6-bit group most significant bit first, into 0-9 a-z A-Z - _", () => {
    // {3,5,7,9,11,15}: 0 011 111111111 011 1 -> 001111|111111|101110 -> 15, 63, 46.
    expect(compressedBitmap([3, 5, 7, 9, 11, 15])).toBe("f_K");
  });

  test("collapses duplicates and ignores order", () => {
    expect(compressedBitmap([5, 3, 2, 5, 3])).toBe("9o");
  });

  test("no index, or only 0 and out-of-range ones, gives no bitmap", () => {
    expect(compressedBitmap([])).toBeUndefined();
    expect(compressedBitmap([0, -4, 1.5, 2 ** 20 + 1])).toBeUndefined();
  });
});

describe("the page's __dyn and __csr", () => {
  test("the mock inbox page gives the values worked out by hand", () => {
    const { json } = htmlScripts(slidePage({ tokens: { dtsg: "d", lsd: "l" }, viewer: true }));
    expect(pageBitmaps(json)).toEqual({ dyn: PAGE.dyn, csr: PAGE.csr });
  });

  test("__dyn takes every define id of every script, nested __bbox ones too, once each", () => {
    const scripts = [
      sjs(handle([define("A", 2)], { __bbox: { define: [define("B", 3)] } })),
      "not json",
      sjs(handle({ __bbox: { require: [handle([define("C", 5), define("A", 2)])] } })),
      sjs(["Other", "handle", null, [[define("D", 40)]]]),
    ];
    expect(pageBitmaps(scripts).dyn).toBe("9o");
  });

  test("without a BootloaderConfig, phdOn is false: csrUpgrade and every rsrcMap entry with c set and not 0", () => {
    const scripts = [
      sjs(bootloader({ csrUpgrade: ":5,9", rsrcMap: resources })),
      sjs(handle({ __bbox: { require: [bootloader({ csrUpgrade: ":9,15" })] } })),
    ];
    expect(pageBitmaps(scripts).csr).toBe("f_K");
  });

  test("phdOn true counts only the rsrcMap entries whose c is 2", () => {
    const config = ["BootloaderConfig", [], { phdOn: true }, 1];
    const scripts = [
      sjs(handle([config]), bootloader({ csrUpgrade: ":5,9", rsrcMap: resources })),
      sjs(bootloader({ csrUpgrade: ":9,15" })),
    ];
    // {5,9,11,15}: 0 00101 1 011 1 1 1 011 1 -> 000101|101111|101110 -> 5, 47, 46.
    expect(pageBitmaps(scripts).csr).toBe("5LK");
  });

  test("skips a part of a Bootloader list that is not a whole number, and 0", () => {
    const scripts = [sjs(bootloader({ csrUpgrade: ":2,x,0,3,-1,5" }))];
    expect(pageBitmaps(scripts).csr).toBe("9o");
  });

  test("a page without define ids or Bootloader indexes leaves both out", () => {
    const scripts = [
      sjs(handle([define("A", 0)]), bootloader({ rsrcMap: { a: { c: 0, p: ":4" } } })),
    ];
    expect(pageBitmaps(scripts)).toEqual({ dyn: undefined, csr: undefined });
  });
});
