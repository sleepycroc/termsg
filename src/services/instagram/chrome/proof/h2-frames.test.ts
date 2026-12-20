import { describe, expect, test } from "bun:test";
import { akamai, h2Opening } from "./h2-frames.ts";

const PREFACE = Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n", "latin1");

const frame = (type: number, flags: number, stream: number, payload: Buffer) => {
  const head = Buffer.alloc(9);
  head.writeUIntBE(payload.length, 0, 3);
  head[3] = type;
  head[4] = flags;
  head.writeUInt32BE(stream, 5);
  return Buffer.concat([head, payload]);
};

const settings = (pairs: [number, number][]) => {
  const out = Buffer.alloc(pairs.length * 6);
  pairs.forEach(([id, value], i) => {
    out.writeUInt16BE(id, i * 6);
    out.writeUInt32BE(value, i * 6 + 2);
  });
  return frame(0x4, 0, 0, out);
};

const u32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value >>> 0);
  return out;
};

/** A HEADERS frame with a PRIORITY block (exclusive bit, dependency, weight byte) and a padding. */
const headers = (stream: number, exclusive: boolean, dependency: number, weight: number) =>
  frame(
    0x1,
    0x20 | 0x8 | 0x4,
    stream,
    Buffer.concat([
      Buffer.from([2]),
      u32((exclusive ? 0x80000000 : 0) | dependency),
      Buffer.from([weight, 0x82, 0x84]),
      Buffer.alloc(2),
    ]),
  );

const CHROME = Buffer.concat([
  PREFACE,
  settings([
    [1, 65536],
    [2, 0],
    [4, 6291456],
    [6, 262144],
  ]),
  frame(0x8, 0, 0, u32(15663105)),
  headers(1, true, 0, 255),
  frame(0x4, 0x1, 0, Buffer.alloc(0)),
  settings([[1, 4096]]),
  frame(0x8, 0, 1, u32(99)),
  headers(3, false, 1, 219),
]);

describe("the HTTP/2 opening reader", () => {
  test("reads SETTINGS in wire order, the connection WINDOW_UPDATE and each stream's priority", () => {
    const reader = h2Opening();
    reader.feed(CHROME);

    expect(reader.result()).toEqual({
      settings: ["1:65536", "2:0", "4:6291456", "6:262144"],
      windowUpdate: 15663105,
      priorityFrames: [],
      headersPriority: [
        [1, "1:0:255"],
        [3, "0:1:219"],
      ],
    });
  });

  test("gives the same result when the bytes arrive one at a time", () => {
    const reader = h2Opening();
    for (const byte of CHROME) reader.feed(Uint8Array.of(byte));

    expect(akamai(reader.result(), [":method", ":authority", ":scheme", ":path", "accept"])).toBe(
      "1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p",
    );
    expect(reader.result().headersPriority).toEqual([
      [1, "1:0:255"],
      [3, "0:1:219"],
    ]);
  });

  test("lists PRIORITY frames, and refuses bytes that are not an HTTP/2 preface", () => {
    const reader = h2Opening();
    reader.feed(Buffer.concat([PREFACE, frame(0x2, 0, 5, Buffer.from([0x80, 0, 0, 3, 200]))]));
    expect(akamai(reader.result(), [":method", ":path"])).toBe("|0|5:1:3:200|m,p");

    expect(() => h2Opening().feed(Buffer.from("GET / HTTP/1.1\r\nHost: x\r\n\r\n"))).toThrow(
      "not an HTTP/2 client preface",
    );
  });
});
