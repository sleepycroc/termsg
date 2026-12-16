import { describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, type AdapterEvent } from "../../core/types.ts";
import { createKakaoAdapter } from "./adapter.ts";
import {
  FakeKakao,
  playOpenRoute,
  withStateDir,
  type ChatWindow,
} from "./fake-kakao.test-support.ts";

const FIRST = chatId("단톡");
const SECOND = chatId("단톡 (2)");
const TWO_ROWS = [{ name: "단톡" }, { name: "단톡" }];

function postsOnPress(kakao: FakeKakao, room: ChatWindow): void {
  room.button.onPerform.set("AXPress", () => {
    const text = room.composer.strings.get("AXValue") ?? "";
    room.transcript.children.push(kakao.bubbleRow({ side: "mine", text, clock: "오후 9:00" }));
    room.composer.strings.set("AXValue", "");
    return true;
  });
}

function twoRooms(kakao: FakeKakao) {
  const first = kakao.chatWindow("단톡");
  const second = kakao.chatWindow("단톡");
  postsOnPress(kakao, first);
  postsOnPress(kakao, second);
  playOpenRoute(kakao, TWO_ROWS, (index) => [first, second][index]);
  return { first, second };
}

describe("chats sharing a title", () => {
  test("refuses to send while a same-titled window it cannot tell apart is open", async () => {
    const kakao = new FakeKakao();
    const { first } = twoRooms(kakao);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      kakao.focus(first.window);
      expect(await rejection(adapter.send(SECOND, "안녕"))).toMatchObject({ kind: "not_sent" });
      expect(await rejection(adapter.fetchMessages(SECOND, { limit: 5 }))).toMatchObject({
        kind: "unavailable",
      });
      expect(first.transcript.children).toEqual([]);
      expect(kakao.world.log).not.toContain("단톡.AXValue=안녕");
    });
  });

  test("sends to the second chat through its own window while the first is open", async () => {
    const kakao = new FakeKakao();
    const { first, second } = twoRooms(kakao);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      await adapter.fetchMessages(FIRST, { limit: 5 });
      expect(await adapter.send(SECOND, "안녕")).toMatchObject({ chatId: SECOND, text: "안녕" });
      expect(first.transcript.children).toEqual([]);
      expect(second.transcript.children).toHaveLength(1);
    });
  });

  test("files new messages of two same-titled windows under their own ids", async () => {
    const kakao = new FakeKakao();
    const { first, second } = twoRooms(kakao);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      await adapter.fetchMessages(FIRST, { limit: 5 });
      await adapter.fetchMessages(SECOND, { limit: 5 });
      const events: AdapterEvent[] = [];
      adapter.subscribe((event) => events.push(event));
      const [tick] = kakao.ticks;
      if (tick === undefined) throw new Error("expected a watch timer");
      await tick();
      first.transcript.children.push(kakao.bubbleRow({ side: "theirs", text: "첫째 방" }));
      second.transcript.children.push(kakao.bubbleRow({ side: "theirs", text: "둘째 방" }));
      await tick();
      expect(
        events.map((event) =>
          event.type === "message" ? [event.message.chatId, event.message.text] : event.type,
        ),
      ).toEqual([
        [FIRST, "첫째 방"],
        [SECOND, "둘째 방"],
      ]);
    });
  });
});
