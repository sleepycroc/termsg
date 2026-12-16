import { describe, expect, test } from "bun:test";
import { attributedBody } from "./fixtures.test-support.ts";
import { appleDate } from "./time.ts";
import { decodeAttributedBody } from "./typedstream.ts";

const ARTICLE_SAMPLE = Uint8Array.fromHex(
  "040b73747265616d747970656481e803840140848484194e534d757461626c654174747269627574656453747269" +
    "6e67008484124e534174747269627574656453747269" +
    "6e67008484084e534f626a6563740085928484840f4e534d757461626c65537472696e67018484084e53537472" +
    "696e67019584012b0a4e6f7465722074657374868402694901" +
    "0a928484840c4e5344696374696f6e61727900958401690192849898" +
    "1d5f5f6b494d4d657373616765506172744174747269627574654e616d6586928484" +
    "84084e534e756d626572008484074e5356616c7565009584012a849b9b00868686",
);

describe("decodeAttributedBody", () => {
  test("reads the published sample stream", () => {
    expect(decodeAttributedBody(ARTICLE_SAMPLE)).toBe("Noter test");
  });

  test("reads multi-byte UTF-8 with a single-byte length", () => {
    expect(decodeAttributedBody(attributedBody("밥 먹었니? 🍚"))).toBe("밥 먹었니? 🍚");
  });

  test("reads 0x81 (u16) and 0x82 (u32) lengths", () => {
    const long = "가".repeat(800);
    const huge = "a".repeat(70_000);
    expect(decodeAttributedBody(attributedBody(long))).toBe(long);
    expect(decodeAttributedBody(attributedBody(huge))).toBe(huge);
  });

  test("returns undefined for blobs without a readable NSString", () => {
    expect(decodeAttributedBody(new Uint8Array([1, 2, 3]))).toBeUndefined();
    const truncated = attributedBody("hello world").subarray(0, -12);
    expect(decodeAttributedBody(truncated)).toBeUndefined();
  });
});

describe("appleDate", () => {
  test("converts nanoseconds since 2001", () => {
    expect(appleDate(787_536_000_000_000_000).toISOString()).toBe("2025-12-16T00:00:00.000Z");
  });

  test("accepts legacy seconds since 2001", () => {
    expect(appleDate(787_536_000).toISOString()).toBe("2025-12-16T00:00:00.000Z");
    expect(appleDate(0).toISOString()).toBe("2001-01-01T00:00:00.000Z");
  });
});
