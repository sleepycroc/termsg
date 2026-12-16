import { describe, expect, test } from "bun:test";
import { FakeKakao, withStateDir } from "./fake-kakao.test-support.ts";
import { KakaoSession } from "./session.ts";
import { WindowTracker } from "./windows.ts";

describe("finding KakaoTalk windows", () => {
  test("finds the chat list through the focused window when AXWindows is empty", () => {
    const kakao = new FakeKakao();
    expect(kakao.app.windows).toEqual([]);
    expect(new WindowTracker().main(kakao.app)?.node).toBe(kakao.main);
  });

  test("keeps the chat list after a chat window takes focus", () => {
    const kakao = new FakeKakao();
    const tracker = new WindowTracker();
    tracker.all(kakao.app);
    const room = kakao.chatWindow("엄마");
    kakao.focus(room.window);
    expect(tracker.main(kakao.app)?.node).toBe(kakao.main);
    expect(tracker.chats(kakao.app).map((chat) => chat.node)).toEqual([room.window]);
  });

  test("recognises a chat window without reading its transcript rows", () => {
    const kakao = new FakeKakao();
    const rows = Array.from({ length: 40 }, (_, index) =>
      kakao.bubbleRow({ side: "mine", text: `말 ${index}` }),
    );
    const room = kakao.chatWindow("엄마", rows);
    kakao.focus(room.window);
    expect(new WindowTracker().chats(kakao.app).map((chat) => chat.node)).toEqual([room.window]);
    expect(rows.every((row) => row.reads === 0)).toBe(true);
  });

  test("forgets a window once it closes", () => {
    const kakao = new FakeKakao();
    const tracker = new WindowTracker();
    const room = kakao.chatWindow("엄마");
    kakao.focus(room.window);
    tracker.all(kakao.app);
    kakao.focus(kakao.main);
    room.window.strings.delete("AXRole");
    expect(tracker.chats(kakao.app)).toEqual([]);
  });

  test("shows the chat list again through 창 > 채팅 when no window holds it", async () => {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마");
    kakao.focus(room.window);
    const item = kakao.node({ role: "AXMenuItem", title: "채팅" });
    item.onPerform.set("AXPress", () => {
      kakao.focus(kakao.main);
      return true;
    });
    const windowMenu = kakao.node({ role: "AXMenuBarItem", title: "창" }, [
      kakao.node({ role: "AXMenu" }, [item]),
    ]);
    kakao.app.links.set("AXMenuBar", kakao.node({ role: "AXMenuBar" }, [windowMenu]));
    await withStateDir(async (dir) => {
      const session = new KakaoSession(kakao.deps(dir));
      expect((await session.chatList(kakao.app)).node).toBe(kakao.main);
    });
  });
});
