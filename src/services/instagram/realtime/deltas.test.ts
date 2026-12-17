import { describe, expect, test } from "bun:test";
import { DeltaError, parseFrame } from "./deltas.ts";
import {
  envelope,
  lsResponse,
  messageDelta,
  messageEntry,
  operation,
} from "./fake-gateway.test-support.ts";
import { ProtobufError } from "./protobuf.ts";

const pushed = {
  threadKey: "17840001",
  messageId: "mid.$x",
  senderId: "9222",
  ms: 1_700_000_000_123,
  text: "hi",
  seq: 777n,
};

describe("realtime frames", () => {
  test("reads a new message out of the protobuf LSResponse inside the JSON envelope", () => {
    expect(parseFrame(envelope([operation.delta(messageDelta(pushed))]))).toEqual([
      {
        kind: "delta",
        seqId: 777n,
        messages: [
          {
            threadKey: "17840001",
            messageId: "mid.$x",
            senderId: "9222",
            sentAt: new Date(1_700_000_000_123),
            text: "hi",
          },
        ],
      },
    ]);
  });

  test("reads subscribe, resnapshot, failure and noop operations in order", () => {
    const ops = [
      operation.subscribe(500n),
      operation.noop(),
      operation.resnapshot("cursor too old"),
      operation.failure("sync broke"),
    ];

    expect(parseFrame(envelope(ops))).toEqual([
      { kind: "subscribed" },
      { kind: "resnapshot", reason: "cursor too old (1)" },
      { kind: "failure", reason: "sync broke" },
    ]);
  });

  test("keeps the highest sequence id and skips entries that are not new messages", () => {
    const delta = JSON.stringify([
      {
        data: {
          slide_delta_processor: [
            { __typename: "SlideUQPPMarkRead", uq_seq_id: "900", thread_fbid: "1" },
            { __typename: "SlideUQPPNewMessage", uq_seq_id: "901", message: { message_id: "m" } },
          ],
          mi_realtime_messaging_payloads: [messageEntry({ ...pushed, text: "", seq: 899n })],
        },
      },
    ]);

    const [op] = parseFrame(envelope([operation.delta(delta)]));

    expect(op).toEqual({
      kind: "delta",
      seqId: 901n,
      messages: [expect.objectContaining({ messageId: "mid.$x", text: "[지원하지 않는 메시지]" })],
    });
  });

  test("skips fixed-width fields it does not use before the operations", () => {
    const response = lsResponse([operation.subscribe(500n)]);
    const fixed32 = [(9 << 3) | 5, 1, 2, 3, 4];
    const fixed64 = [(10 << 3) | 1, 1, 2, 3, 4, 5, 6, 7, 8];
    const bytes = Uint8Array.from([...fixed32, ...fixed64, ...response]);

    expect(parseFrame(JSON.stringify({ payload: bytes.toBase64() }))).toEqual([
      { kind: "subscribed" },
    ]);
  });

  test("reports a frame that is not the envelope or not protobuf", () => {
    expect(() => parseFrame("not json")).toThrow(DeltaError);
    expect(() => parseFrame('{"request_id":null}')).toThrow(DeltaError);
    expect(() =>
      parseFrame(JSON.stringify({ payload: Uint8Array.of(0x12, 0x09).toBase64() })),
    ).toThrow(ProtobufError);
    expect(() => parseFrame(envelope([operation.delta("{broken")]))).toThrow(DeltaError);
  });
});
