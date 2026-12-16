import { describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { ChatWindow as ChatView } from "./chat-window.ts";
import { FakeKakao, withStateDir, type ChatWindow } from "./fake-kakao.test-support.ts";
import { sendText } from "./send.ts";
import { KakaoSession } from "./session.ts";

type Reaction = (kakao: FakeKakao, room: ChatWindow) => void;

const POSTS_BUBBLE: Reaction = (kakao, room) => {
  const text = room.composer.strings.get("AXValue") ?? "";
  room.transcript.children.push(kakao.bubbleRow({ side: "mine", text, clock: "오후 9:00" }));
  room.composer.strings.set("AXValue", "");
};
const CLEARS_ONLY: Reaction = (_kakao, room) => {
  room.composer.strings.set("AXValue", "");
};
const IGNORES: Reaction = () => {};
const REPLACES: Reaction = (_kakao, room) => {
  room.composer.strings.set("AXValue", "다른 글");
};

async function sendWith(
  react: Reaction,
  setup: (room: ChatWindow) => void = () => {},
  button = true,
) {
  const kakao = new FakeKakao();
  const room = kakao.chatWindow(
    "엄마",
    [kakao.bubbleRow({ side: "mine", text: "안녕", clock: "오후 8:00" })],
    button,
  );
  room.button.onPerform.set("AXPress", () => {
    react(kakao, room);
    return false;
  });
  setup(room);
  const outcome = await withStateDir(async (dir) => {
    const session = new KakaoSession(kakao.deps(dir));
    return sendText(session, await session.connect(), new ChatView(room.window), "안녕").catch(
      (error: unknown) => error,
    );
  });
  return { kakao, room, outcome };
}

describe("send verification", () => {
  test("is sent when a new outgoing bubble shows the text, even if the press reported an error", async () => {
    expect((await sendWith(POSTS_BUBBLE)).outcome).toBe("bubble");
  });

  test("is sent when KakaoTalk empties the composer", async () => {
    expect((await sendWith(CLEARS_ONLY)).outcome).toBe("composer_cleared");
  });

  test("is not_sent when the text stays in the composer, which is then cleared", async () => {
    const { outcome, room } = await sendWith(IGNORES);
    expect(outcome).toMatchObject({ kind: "not_sent" });
    expect(room.composer.strings.get("AXValue")).toBe("");
  });

  test("is uncertain when the composer ends up holding other text", async () => {
    const { outcome, room } = await sendWith(REPLACES);
    expect(outcome).toMatchObject({ kind: "uncertain" });
    expect(room.composer.strings.get("AXValue")).toBe("다른 글");
  });

  test("never presses 전송 twice", async () => {
    const { kakao } = await sendWith(IGNORES);
    expect(kakao.world.log.filter((entry) => entry === "전송.AXPress")).toHaveLength(1);
  });

  test("leaves a draft in the composer untouched and sends nothing", async () => {
    const { outcome, room, kakao } = await sendWith(POSTS_BUBBLE, (r) =>
      r.composer.strings.set("AXValue", "쓰던 말"),
    );
    expect(outcome).toMatchObject({ kind: "not_sent" });
    expect(room.composer.strings.get("AXValue")).toBe("쓰던 말");
    expect(kakao.world.log).not.toContain("전송.AXPress");
  });

  test("treats the composer placeholder as empty", async () => {
    const { outcome } = await sendWith(POSTS_BUBBLE, (r) =>
      r.composer.strings.set("AXValue", "메시지 입력"),
    );
    expect(outcome).toBe("bubble");
  });

  test("presses Return when the window has no send button", async () => {
    const { kakao, outcome } = await sendWith(IGNORES, () => {}, false);
    expect(kakao.system.returns).toEqual([4242]);
    expect(outcome).toMatchObject({ kind: "not_sent" });
  });

  test("is not_sent when the composer is missing", async () => {
    const kakao = new FakeKakao();
    const empty = kakao.node({ role: "AXWindow", title: "엄마" });
    const error = await withStateDir(async (dir) => {
      const session = new KakaoSession(kakao.deps(dir));
      return rejection(sendText(session, await session.connect(), new ChatView(empty), "안녕"));
    });
    expect(error).toMatchObject({ kind: "not_sent" });
  });
});
