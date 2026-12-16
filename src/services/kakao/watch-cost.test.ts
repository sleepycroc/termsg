import { describe, expect, test } from "bun:test";
import type { Adapter } from "../../core/adapter.ts";
import { chatId, type AdapterEvent } from "../../core/types.ts";
import type { FakeAxNode } from "../../platform/macos/fake-ax.test-support.ts";
import { createKakaoAdapter } from "./adapter.ts";
import { FakeKakao, playOpenRoute, withStateDir } from "./fake-kakao.test-support.ts";

const MOM = chatId("엄마");
const STEADY_READS = 30;

/** A chat list of 31 rows and an open chat of 61 rows whose only date row is the first. */
function busyKakao() {
  const kakao = new FakeKakao();
  const bubbles = Array.from({ length: 60 }, (_, index) =>
    kakao.bubbleRow(
      index % 2 === 0
        ? { side: "theirs", sender: "엄마", text: `말 ${index}`, clock: "오후 8:00" }
        : { side: "mine", text: `답 ${index}`, clock: "오후 8:00" },
    ),
  );
  const room = kakao.chatWindow("엄마", [kakao.dateRow("2026년 12월 15일 월요일"), ...bubbles]);
  const friends = Array.from({ length: 30 }, (_, index) => ({
    name: `친구 ${index}`,
    preview: "ㅎㅇ",
    time: "어제",
  }));
  const listRows = playOpenRoute(kakao, [{ name: "엄마", preview: "답 59" }, ...friends], {
    엄마: room,
  });
  return { kakao, room, listRows };
}

async function watching(kakao: FakeKakao, adapter: Adapter) {
  await adapter.listChats();
  await adapter.fetchMessages(MOM, { limit: 1 });
  const events: AdapterEvent[] = [];
  adapter.subscribe((event) => events.push(event));
  const [tick] = kakao.ticks;
  if (tick === undefined) throw new Error("expected a watch timer");
  await tick();
  await tick();
  return { events, tick };
}

const readsOf = (nodes: readonly FakeAxNode[]) => nodes.map((node) => node.reads);

describe("watch cost", () => {
  test("an unchanged tick reads a few attributes and parses no row", async () => {
    const { kakao, room, listRows } = busyKakao();
    await withStateDir(async (dir) => {
      const { tick } = await watching(kakao, createKakaoAdapter(kakao.deps(dir)));
      const rows = [...listRows, ...room.transcript.children];
      const before = readsOf(rows);
      kakao.world.reads = 0;
      await tick();
      expect(kakao.world.reads).toBeLessThan(STEADY_READS);
      expect(readsOf(rows)).toEqual(before);
    });
  });

  test("walks only the last rows when a chat window grows", async () => {
    const { kakao, room } = busyKakao();
    await withStateDir(async (dir) => {
      const { events, tick } = await watching(kakao, createKakaoAdapter(kakao.deps(dir)));
      const early = room.transcript.children.slice(0, 30);
      const before = readsOf(early);
      room.transcript.children.push(kakao.bubbleRow({ side: "theirs", text: "새 말" }));
      await tick();
      expect(events).toMatchObject([{ type: "message", message: { text: "새 말" } }]);
      expect(readsOf(early)).toEqual(before);
    });
  });

  test("gives a watched bubble the id a later full fetch gives it", async () => {
    const { kakao, room } = busyKakao();
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      const { events, tick } = await watching(kakao, adapter);
      room.transcript.children.push(
        kakao.bubbleRow({ side: "theirs", text: "새 말", clock: "오후 9:01" }),
      );
      await tick();
      const [event] = events;
      const fetched = (await adapter.fetchMessages(MOM, { limit: 100 })).at(-1);
      expect(event?.type === "message" ? event.message.id : undefined).toBe(fetched?.id);
      expect(fetched?.sentAt).toEqual(new Date(2026, 11, 15, 21, 1));
    });
  });

  test("emits a watched bubble repeating an earlier day's text and minute under a new id", async () => {
    const kakao = new FakeKakao();
    const filler = Array.from({ length: 30 }, (_, index) =>
      kakao.bubbleRow({ side: "mine", text: `답 ${index}`, clock: "오후 8:00" }),
    );
    const room = kakao.chatWindow("엄마", [
      kakao.dateRow("2026년 12월 14일 일요일"),
      kakao.bubbleRow({ side: "theirs", sender: "엄마", text: "ㅇㅇ", clock: "오후 9:00" }),
      kakao.dateRow("2026년 12월 15일 월요일"),
      ...filler,
    ]);
    playOpenRoute(kakao, [{ name: "엄마", preview: "답 29" }], { 엄마: room });
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      const { events, tick } = await watching(kakao, adapter);
      const seen = (await adapter.fetchMessages(MOM, { limit: 100 })).map((message) => message.id);
      room.transcript.children.push(
        kakao.bubbleRow({ side: "theirs", text: "ㅇㅇ", clock: "오후 9:00" }),
      );
      await tick();
      const [event] = events;
      const id = event?.type === "message" ? event.message.id : undefined;
      expect(seen).not.toContain(id);
      expect((await adapter.fetchMessages(MOM, { limit: 100 })).at(-1)?.id).toBe(id);
    });
  });

  test("reports a locked screen once and its end silently", async () => {
    const { kakao, room } = busyKakao();
    await withStateDir(async (dir) => {
      const { events, tick } = await watching(kakao, createKakaoAdapter(kakao.deps(dir)));
      kakao.world.locked = true;
      await tick();
      await tick();
      await tick();
      kakao.world.locked = false;
      await tick();
      room.transcript.children.push(kakao.bubbleRow({ side: "theirs", text: "새 말" }));
      await tick();
      expect(events.map((event) => event.type)).toEqual(["error", "message"]);
      expect(events[0]).toMatchObject({ error: { kind: "unavailable" } });
    });
  });
});
