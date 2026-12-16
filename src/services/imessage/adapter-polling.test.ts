import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterEvent } from "../../core/types.ts";
import { MOM, SMS, runCleanup, setup } from "./adapter.test-support.ts";
import { appleNanos, attributedBody } from "./fixtures.test-support.ts";

afterEach(runCleanup);

describe("imessage adapter polling", () => {
  test("polling emits only rows above the watermark, once each", async () => {
    const { adapter, fixture, tick, stops } = setup();
    const events: AdapterEvent[] = [];
    const unsubscribe = adapter.subscribe((event) => events.push(event));
    tick();
    expect(events).toEqual([]);

    fixture.message({
      chat: SMS,
      handle: "+15550001111",
      text: "new one",
      date: appleNanos("2026-12-16T10:00:00Z"),
    });
    fixture.message({
      chat: MOM,
      handle: "+821012345678",
      body: attributedBody("두번째"),
      date: appleNanos("2026-12-16T10:01:00Z"),
    });
    tick();
    tick();
    expect(
      events.map((e) => (e.type === "message" ? [e.message.chatId, e.message.text] : e.type)),
    ).toEqual([
      [SMS, "new one"],
      [MOM, "두번째"],
    ]);

    unsubscribe();
    expect(stops()).toBe(1);
  });

  test("re-subscribing keeps the watermark: no replay, nothing skipped", async () => {
    const { adapter, fixture, tick } = setup();
    const texts: string[] = [];
    const listener = (event: AdapterEvent) => {
      if (event.type === "message") texts.push(event.message.text);
    };
    const unsubscribe = adapter.subscribe(listener);
    fixture.message({ chat: SMS, handle: "+15550001111", text: "seen", date: 800_000_000 });
    tick();
    unsubscribe();

    fixture.message({ chat: SMS, handle: "+15550001111", text: "while away", date: 800_000_060 });
    adapter.subscribe(listener);
    tick();

    expect(texts).toEqual(["seen", "while away"]);
  });
});
