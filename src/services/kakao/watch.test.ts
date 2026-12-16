import { describe, expect, test } from "bun:test";
import { chatId } from "../../core/types.ts";
import { NOW } from "./fake-kakao.test-support.ts";
import type { Bubble } from "./transcript.ts";
import { KakaoWatcher, firstNewBubble, type ChatSnapshot, type Snapshot } from "./watch.ts";

const MOM = chatId("엄마");
const BOSS = chatId("김팀장");

function bubbles(...texts: readonly string[]): Bubble[] {
  return texts.map((text) => ({ sender: "엄마", text, mine: false, sentAt: NOW, dated: true }));
}

function snapshot(
  rows: number,
  tail: readonly Bubble[],
  chats: readonly ChatSnapshot[] = [],
): Snapshot {
  return { chats, windows: [{ id: MOM, rows, readTail: () => [...tail] }] };
}

function bossChat(unread: number, preview = "내일 봐요"): ChatSnapshot {
  return { id: BOSS, title: "김팀장", unread, preview, at: NOW };
}

describe("tail diffing", () => {
  test("finds appended bubbles when the tail window slides", () => {
    expect(firstNewBubble(bubbles("a", "b", "c"), bubbles("b", "c", "d"), 1)).toBe(2);
  });

  test("uses the row growth when identical bubbles repeat", () => {
    expect(firstNewBubble(bubbles("ㅋ", "ㅋ", "ㅋ"), bubbles("ㅋ", "ㅋ", "ㅋ"), 1)).toBe(2);
  });

  test("finds nothing new when rows were only unloaded", () => {
    expect(firstNewBubble(bubbles("a", "b", "c"), bubbles("a", "b", "c"), -5)).toBe(3);
  });

  test("treats a tail with no overlap as all new", () => {
    expect(firstNewBubble(bubbles("a"), bubbles("x", "y"), 2)).toBe(0);
  });
});

describe("watcher", () => {
  test("only records a baseline on the first snapshot", () => {
    const watcher = new KakaoWatcher();
    expect(watcher.step(snapshot(2, bubbles("a", "b"), [bossChat(1)]), NOW)).toEqual([]);
  });

  test("reports bubbles added to an open chat window", () => {
    const watcher = new KakaoWatcher();
    watcher.step(snapshot(2, bubbles("a", "b")), NOW);
    const found = watcher.step(snapshot(3, bubbles("a", "b", "c")), NOW);
    expect(found.map((message) => [message.chatId, message.text])).toEqual([[MOM, "c"]]);
  });

  test("does not walk a window whose row count did not change", () => {
    const watcher = new KakaoWatcher();
    watcher.step(snapshot(2, bubbles("a", "b")), NOW);
    let walked = false;
    const unchanged: Snapshot = {
      chats: [],
      windows: [
        {
          id: MOM,
          rows: 2,
          readTail: () => {
            walked = true;
            return bubbles("a", "b", "c");
          },
        },
      ],
    };
    expect(watcher.step(unchanged, NOW)).toEqual([]);
    expect(walked).toBe(false);
  });

  test("reports a closed chat's list preview when its unread count grows", () => {
    const watcher = new KakaoWatcher();
    watcher.step({ chats: [bossChat(0)], windows: [] }, NOW);
    const found = watcher.step({ chats: [bossChat(1, "회의 10시")], windows: [] }, NOW);
    expect(found).toMatchObject([
      { chatId: BOSS, sender: "김팀장", text: "회의 10시", fromMe: false },
    ]);
  });

  test("ignores unread changes of chats with an open window", () => {
    const watcher = new KakaoWatcher();
    const momChat: ChatSnapshot = { id: MOM, title: "엄마", unread: 0, preview: "a", at: NOW };
    watcher.step(snapshot(1, bubbles("a"), [momChat]), NOW);
    expect(watcher.step(snapshot(1, bubbles("a"), [{ ...momChat, unread: 3 }]), NOW)).toEqual([]);
  });
});
