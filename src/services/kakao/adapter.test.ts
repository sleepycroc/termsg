import { describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, type AdapterEvent } from "../../core/types.ts";
import { createKakaoAdapter } from "./adapter.ts";
import { FakeKakao, playOpenRoute, withStateDir } from "./fake-kakao.test-support.ts";
import { verifyKakao } from "./index.ts";

function momRoom(kakao: FakeKakao) {
  const room = kakao.chatWindow("엄마", [
    kakao.bubbleRow({ side: "theirs", sender: "엄마", text: "밥 먹었니", clock: "오후 8:12" }),
    kakao.bubbleRow({ side: "theirs", text: "어디야", clock: "오후 8:13" }),
    kakao.bubbleRow({ side: "mine", text: "곧 가", clock: "오후 8:14" }),
  ]);
  playOpenRoute(kakao, [{ name: "엄마", preview: "곧 가", time: "오후 8:14" }], { 엄마: room });
  return room;
}

describe("kakao adapter", () => {
  test("reports a locked screen as unavailable instead of an empty list", async () => {
    const kakao = new FakeKakao();
    kakao.setList([{ name: "엄마" }]);
    kakao.world.locked = true;
    await withStateDir(async (dir) => {
      const error = await rejection(createKakaoAdapter(kakao.deps(dir)).listChats());
      expect(error).toBeInstanceOf(AdapterError);
      expect(error).toMatchObject({ kind: "unavailable" });
    });
  });

  test("reports missing Accessibility access as a permission error", async () => {
    const kakao = new FakeKakao();
    kakao.system.isTrusted = false;
    await withStateDir(async (dir) => {
      expect(await rejection(createKakaoAdapter(kakao.deps(dir)).listChats())).toMatchObject({
        kind: "permission",
      });
    });
  });

  test("reports KakaoTalk not running as unavailable", async () => {
    const kakao = new FakeKakao();
    kakao.system.pid = undefined;
    await withStateDir(async (dir) => {
      expect(await rejection(createKakaoAdapter(kakao.deps(dir)).listChats())).toMatchObject({
        kind: "unavailable",
      });
    });
  });

  test("gives chats sharing a title distinct ids that survive a restart", async () => {
    const kakao = new FakeKakao();
    kakao.setList([{ name: "엄마", unread: 1 }, { name: "김팀장" }, { name: "엄마" }]);
    await withStateDir(async (dir) => {
      const first = await createKakaoAdapter(kakao.deps(dir)).listChats();
      expect(first.map((chat): string => chat.id)).toEqual(["엄마", "김팀장", "엄마 (2)"]);
      expect(first.map((chat) => chat.title)).toEqual(["엄마", "김팀장", "엄마 (2)"]);
      const again = await createKakaoAdapter(kakao.deps(dir)).listChats();
      expect(again.map((chat) => chat.id)).toEqual(first.map((chat) => chat.id));
    });
  });

  test("lists the preview as the chat's last message", async () => {
    const kakao = new FakeKakao();
    kakao.setList([{ name: "엄마", preview: "밥 먹었니", unread: 2 }]);
    await withStateDir(async (dir) => {
      const [mom] = await createKakaoAdapter(kakao.deps(dir)).listChats();
      expect(mom).toMatchObject({ title: "엄마", unread: 2, lastMessage: { text: "밥 먹었니" } });
    });
  });

  test("fetches messages oldest first, a page at a time", async () => {
    const kakao = new FakeKakao();
    momRoom(kakao);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      const [mom] = await adapter.listChats();
      if (mom === undefined) throw new Error("expected the chat");
      const latest = await adapter.fetchMessages(mom.id, { limit: 2 });
      expect(latest.map((m) => [m.text, m.fromMe])).toEqual([
        ["어디야", false],
        ["곧 가", true],
      ]);
      const [oldestShown] = latest;
      if (oldestShown === undefined) throw new Error("expected a page");
      const older = await adapter.fetchMessages(mom.id, { limit: 2, before: oldestShown.id });
      expect(older.map((m) => m.text)).toEqual(["밥 먹었니"]);
    });
  });

  test("returns the sent bubble as the message", async () => {
    const kakao = new FakeKakao();
    const room = momRoom(kakao);
    room.button.onPerform.set("AXPress", () => {
      room.transcript.children.push(
        kakao.bubbleRow({ side: "mine", text: "응", clock: "오후 9:00" }),
      );
      room.composer.strings.set("AXValue", "");
      return true;
    });
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      const [mom] = await adapter.listChats();
      if (mom === undefined) throw new Error("expected the chat");
      expect(await adapter.send(mom.id, "응")).toMatchObject({
        chatId: mom.id,
        text: "응",
        fromMe: true,
      });
    });
  });

  test("refuses text with a NUL character before touching KakaoTalk", async () => {
    const kakao = new FakeKakao();
    momRoom(kakao);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      expect(await rejection(adapter.send(chatId("엄마"), "안\u0000녕"))).toMatchObject({
        kind: "not_sent",
      });
      expect(kakao.world.log).toEqual([]);
    });
  });

  test("reads a page from the end up to the nearest date row", async () => {
    const kakao = new FakeKakao();
    const said = (index: number) =>
      kakao.bubbleRow({ side: "theirs", sender: "엄마", text: `말 ${index}` });
    const older = Array.from({ length: 30 }, (_, index) => said(index));
    const newer = Array.from({ length: 10 }, (_, index) => said(30 + index));
    const rows = [...older, kakao.dateRow("2026년 12월 15일 월요일"), ...newer];
    const room = kakao.chatWindow("엄마", rows);
    kakao.setList([{ name: "엄마" }]);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      kakao.focus(room.window);
      const page = await adapter.fetchMessages(chatId("엄마"), { limit: 2 });
      expect(page.map((message) => message.text)).toEqual(["말 38", "말 39"]);
      expect(older.every((row) => row.reads === 0)).toBe(true);
    });
  });

  test("reports a chat that cannot be opened as not_sent", async () => {
    const kakao = new FakeKakao();
    playOpenRoute(kakao, [{ name: "엄마" }], {});
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      expect(await rejection(adapter.send(chatId("엄마"), "응"))).toMatchObject({
        kind: "not_sent",
      });
      expect(await rejection(adapter.send(chatId("없는방"), "응"))).toMatchObject({
        kind: "not_sent",
      });
    });
  });

  test("emits new messages of open chats and errors while the screen is locked", async () => {
    const kakao = new FakeKakao();
    const room = momRoom(kakao);
    await withStateDir(async (dir) => {
      const adapter = createKakaoAdapter(kakao.deps(dir));
      await adapter.listChats();
      kakao.focus(room.window);
      const events: AdapterEvent[] = [];
      const unsubscribe = adapter.subscribe((event) => events.push(event));
      const [tick] = kakao.ticks;
      if (tick === undefined) throw new Error("expected a watch timer");
      await tick();
      room.transcript.children.push(
        kakao.bubbleRow({ side: "theirs", text: "빨리 와", clock: "오후 9:01" }),
      );
      await tick();
      kakao.world.locked = true;
      await tick();
      expect(events.map((e) => (e.type === "message" ? e.message.text : e.type))).toEqual([
        "빨리 와",
        "error",
      ]);
      unsubscribe();
      expect(kakao.ticks).toEqual([]);
    });
  });

  test("verify names the account after the chat list window", async () => {
    const kakao = new FakeKakao();
    await withStateDir(async (dir) => {
      expect(await verifyKakao(kakao.deps(dir))).toEqual({ account: "카카오톡" });
    });
  });
});
