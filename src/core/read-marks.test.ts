import { describe, expect, test } from "bun:test";
import { chat, message } from "./fixtures.test-support.ts";
import { applyMarks, markOpened, markShown } from "./read-marks.ts";

const mom = chat("kakao", "엄마", 2);

describe("read marks", () => {
  test("messages received while the chat is open count as read; my own do not", () => {
    const opened = markOpened([], mom);
    const shown = markShown(
      markShown(opened, message("kakao", mom.id, "새 메시지", 10)),
      message("kakao", mom.id, "내 답장", 11, true),
    );
    const { chats } = applyMarks(shown, [{ ...mom, unread: 4 }]);
    expect(chats[0]?.unread).toBe(1);
  });

  test("a mark shrinks when the service's own app read some of the chat meanwhile", () => {
    const opened = markOpened([], { ...mom, unread: 3 });
    const afterOtherApp = applyMarks(opened, [{ ...mom, unread: 1 }]);
    expect(afterOtherApp.chats[0]?.unread).toBe(0);
    const later = applyMarks(afterOtherApp.marks, [{ ...mom, unread: 2 }]);
    expect(later.chats[0]?.unread).toBe(1);
  });
});
