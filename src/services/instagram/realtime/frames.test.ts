import { describe, expect, test } from "bun:test";
import { decodeFrames, encodeFrame, FrameError, joinFrames, type DgwFrame } from "./frames.ts";

describe("gateway frames", () => {
  test("lays out a data frame little-endian with the ack flag in the ack id's top bit", () => {
    const bytes = encodeFrame({
      kind: "data",
      stream: 0x0102,
      ackId: 5,
      needsAck: true,
      payload: "{}",
    });

    expect([...bytes]).toEqual([13, 0x02, 0x01, 4, 0, 0, 5, 0x80, 0x7b, 0x7d]);
  });

  test("lays out establish and ack frames with a 3-byte length", () => {
    expect([...encodeFrame({ kind: "establish", stream: 1, params: "" })]).toEqual([
      15, 1, 0, 0, 0, 0,
    ]);
    expect([...encodeFrame({ kind: "ack", stream: 1, ackId: 0x0203 })]).toEqual([
      12, 1, 0, 2, 0, 0, 3, 2,
    ]);
    expect([...encodeFrame({ kind: "ping" })]).toEqual([9]);
  });

  test("reads every frame of one message back, including UTF-8 payloads", () => {
    const frames: DgwFrame[] = [
      { kind: "establish", stream: 0, params: '{"code":200}' },
      { kind: "data", stream: 0, ackId: 0x7fff, needsAck: false, payload: '{"t":"안녕"}' },
      { kind: "ack", stream: 3, ackId: 9 },
      { kind: "end", stream: 3 },
      { kind: "pong" },
      { kind: "deauth" },
      { kind: "drain" },
    ];

    expect(decodeFrames(joinFrames(frames))).toEqual(frames);
  });

  test("reads the extended data frame's payload after its content-type byte", () => {
    const bytes = Uint8Array.of(17, 0, 0, 5, 0, 0, 1, 0x80, 0, 0x7b, 0x7d);

    expect(decodeFrames(bytes)).toEqual([
      { kind: "data", stream: 0, ackId: 1, needsAck: true, payload: "{}" },
    ]);
  });

  test("reports a frame cut short instead of reading past it", () => {
    const whole = encodeFrame({
      kind: "data",
      stream: 0,
      ackId: 1,
      needsAck: false,
      payload: "abc",
    });

    expect(() => decodeFrames(whole.subarray(0, whole.length - 1))).toThrow(FrameError);
  });
});
