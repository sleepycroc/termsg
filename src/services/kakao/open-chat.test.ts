import { describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { chatId } from "../../core/types.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { FakeKakao, playOpenRoute, withStateDir } from "./fake-kakao.test-support.ts";
import { openChat } from "./open-chat.ts";
import { KakaoSession } from "./session.ts";

async function open(kakao: FakeKakao, title: string, occurrence = 0) {
  return withStateDir(async (dir) => {
    const session = new KakaoSession(kakao.deps(dir));
    const id = chatId(occurrence === 0 ? title : `${title} (${occurrence + 1})`);
    const ref = { id, title, occurrence, shared: occurrence > 0 };
    return (await openChat(session, await session.connect(), ref)).node;
  });
}

describe("opening a chat", () => {
  test("filters the list, shows the row menu and presses 채팅방 열기", async () => {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마");
    playOpenRoute(kakao, [{ name: "김팀장" }, { name: "엄마" }], { 엄마: room });
    expect(await open(kakao, "엄마")).toBe(room.window);
    expect(kakao.world.log).toContain("AXTextField.AXSelectedText=엄마");
    expect(kakao.world.log).toContain("채팅방 열기.AXPress");
  });

  test("brings KakaoTalk to the front for the menu and hands the front back", async () => {
    const kakao = new FakeKakao();
    playOpenRoute(kakao, [{ name: "엄마" }], { 엄마: kakao.chatWindow("엄마") });
    await open(kakao, "엄마");
    const log = kakao.world.log;
    const raised = log.indexOf("KakaoTalk.AXFrontmost=true");
    const pressed = log.indexOf("채팅방 열기.AXPress");
    const restored = log.indexOf("Terminal.AXFrontmost=true");
    expect(raised).toBeGreaterThanOrEqual(0);
    expect(pressed).toBeGreaterThan(raised);
    expect(restored).toBeGreaterThan(pressed);
  });

  test("clears the search so the full list comes back", async () => {
    const kakao = new FakeKakao();
    playOpenRoute(kakao, [{ name: "김팀장" }, { name: "엄마" }], {
      엄마: kakao.chatWindow("엄마"),
    });
    await open(kakao, "엄마");
    expect(kakao.table.children).toHaveLength(2);
  });

  test("opens the second row for the second chat sharing a title", async () => {
    const kakao = new FakeKakao();
    playOpenRoute(kakao, [{ name: "엄마" }, { name: "엄마" }], { 엄마: kakao.chatWindow("엄마") });
    kakao.table.children.forEach((row, index) =>
      row.children[0]?.strings.set("AXTitle", `cell-${index}`),
    );
    await open(kakao, "엄마", 1);
    expect(kakao.world.log).toContain("cell-1.AXShowMenu");
    expect(kakao.world.log).not.toContain("cell-0.AXShowMenu");
  });

  test("returns an open chat window without touching the front app", async () => {
    const kakao = new FakeKakao();
    const room = kakao.chatWindow("엄마");
    kakao.focus(room.window);
    expect(await open(kakao, "엄마")).toBe(room.window);
    expect(kakao.world.log).toEqual([]);
  });

  test("fails as unavailable when no row has the name", async () => {
    const kakao = new FakeKakao();
    playOpenRoute(kakao, [{ name: "김팀장" }], {});
    const error = await rejection(open(kakao, "엄마"));
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ kind: "unavailable" });
    expect(kakao.world.log).toContain("Terminal.AXFrontmost=true");
  });
});
