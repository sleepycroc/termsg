import { describe, expect, test } from "bun:test";
import {
  encodeFrame,
  frameReader,
  jsonPayload,
  MAX_FRAME_BYTES,
  readJson,
  readU32,
  TO_HELPER,
  u32Payload,
} from "./ipc.ts";

describe("the frame codec", () => {
  test("round-trips frames whatever the chunk boundaries", () => {
    const frames = [
      encodeFrame(TO_HELPER.req, 1, jsonPayload({ url: "https://127.0.0.1/" })),
      encodeFrame(TO_HELPER.reqBody, 1, new Uint8Array([0, 255, 7])),
      encodeFrame(TO_HELPER.credit, 4_000_000_000, u32Payload(1024)),
      encodeFrame(TO_HELPER.ping, 0),
    ];
    const stream = Buffer.concat(frames);
    for (const cut of [1, 3, 9, 13, stream.length - 1]) {
      const read = frameReader();
      const out = [...read(stream.subarray(0, cut)), ...read(stream.subarray(cut))];

      expect(out.map((f) => [f.type, f.id])).toEqual([
        [TO_HELPER.req, 1],
        [TO_HELPER.reqBody, 1],
        [TO_HELPER.credit, 4_000_000_000],
        [TO_HELPER.ping, 0],
      ]);
      expect(readJson(out[0]?.payload ?? new Uint8Array())).toEqual({ url: "https://127.0.0.1/" });
      expect([...(out[1]?.payload ?? [])]).toEqual([0, 255, 7]);
      expect(readU32(out[2]?.payload ?? new Uint8Array())).toBe(1024);
      expect(out[3]?.payload.length).toBe(0);
    }
  });

  test("refuses a frame over the cap instead of buffering it", () => {
    const header = new Uint8Array(4);
    new DataView(header.buffer).setUint32(0, MAX_FRAME_BYTES + 1);

    expect(() => frameReader()(header)).toThrow(`bad frame length ${MAX_FRAME_BYTES + 1}`);
  });
});
