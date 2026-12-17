import { describe, expect, test } from "bun:test";
import { messageUpdate } from "./fake-gateway.test-support.ts";
import { parseUpdate } from "./lightspeed.ts";

const wrap = (step: unknown, more: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({ payload: JSON.stringify({ name: null, step }), sp: [], ...more });

describe("lightspeed updates", () => {
  test("reads a new message's thread key, id, sender, time and text, resolving stored values", () => {
    const update = parseUpdate(
      messageUpdate({
        threadKey: "17840000",
        messageId: "mid.$x",
        senderId: "9222",
        ms: 1_700_000,
        text: "hi",
      }),
    );

    expect(update).toEqual({
      messages: [
        {
          threadKey: "17840000",
          messageId: "mid.$x",
          senderId: "9222",
          sentAt: new Date(1_700_000),
          text: "hi",
        },
      ],
    });
  });

  test("reads upsertMessage and calls nested in a branch; ignores other procedures", () => {
    const args = ["yo", null, 0, [19, "5"], null, [19, "10"], null, null, "mid.u", null, [19, "7"]];
    const step = [1, [5, "updateReadReceipt", 1, 2], [23, [9], [5, "upsertMessage", ...args]]];

    expect(
      parseUpdate(wrap(step))?.messages.map((m) => [m.messageId, m.threadKey, m.text]),
    ).toEqual([["mid.u", "5", "yo"]]);
  });

  test("labels a message without text and skips one without a message id", () => {
    const blank = ["", null, 0, [19, "5"], null, [19, "10"], null, null, "mid.m", null, [19, "7"]];
    const broken = ["x", null, 0, [19, "5"], null, [19, "10"], null, null, null, null, [19, "7"]];
    const step = [1, [5, "insertMessage", ...blank], [5, "insertMessage", ...broken]];

    expect(parseUpdate(wrap(step))?.messages.map((m) => m.text)).toEqual([
      "[지원하지 않는 메시지]",
    ]);
  });

  test("keeps the request id of an answer and rejects what is not an update", () => {
    expect(parseUpdate(wrap([1], { request_id: 1 }))).toEqual({ requestId: 1, messages: [] });
    expect(parseUpdate("not json")).toBeUndefined();
    expect(parseUpdate('{"payload":"{broken"}')).toBeUndefined();
    expect(parseUpdate('{"other":1}')).toBeUndefined();
  });
});
