import { afterEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../core/adapter.ts";
import { noticeText } from "../core/labels.ts";
import { chatId, messageId, type ServiceId } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { COLORS } from "./theme.ts";
import { KEYS, runTui, seededAdapters } from "./terminal.test-support.ts";

const SIZE = { columns: 100, rows: 30 };
const USER_BG = Number.parseInt(COLORS.userMessageBg.slice(1), 16);
const CHAT_PROMPT = "[카톡 → 엄마] >";
/** Rows after the first start under the text, after the prompt and its space. */
const INDENT = " ".repeat(Bun.stringWidth(`${CHAT_PROMPT} `));
const MULTILINE_NOTICE = noticeText({ code: "multilineCommand" });

let running: ReturnType<typeof runTui> | undefined;

afterEach(async () => {
  running?.press(KEYS.ctrlC);
  await running?.exited;
  running = undefined;
});

function recordingDemo() {
  const sends: string[] = [];
  const searches: string[] = [];
  const adapters = new Map(createDemoAdapters(() => new Date("2026-12-15T21:30:00Z")));
  const kakao = adapters.get("kakao");
  if (kakao === undefined) throw new Error("no demo kakao adapter");
  adapters.set("kakao", {
    ...kakao,
    send: (id, text) => {
      sends.push(text);
      return kakao.send(id, text);
    },
    search: (query) => {
      searches.push(query);
      if (kakao.search === undefined) throw new Error("no demo kakao search");
      return kakao.search(query);
    },
  });
  return { adapters, sends, searches };
}

function launch(adapters: ReadonlyMap<ServiceId, Adapter>, kitty = true) {
  running = runTui(adapters, SIZE, { demo: true, mode: "regular" }, kitty);
  return running;
}

type Tui = ReturnType<typeof launch>;

const editorRows = (tui: Tui) => tui.live().input.map((row) => row.trimEnd());
const transcript = (tui: Tui) => tui.live().transcript.map((line) => line.trimEnd());
const idle = (tui: Tui, prompt: string) =>
  tui.waitFor(
    () => tui.inputLine() === prompt && /^─+$/.test(tui.live().top),
    `an idle editor showing ${JSON.stringify(prompt)}`,
  );

async function openMom(tui: Tui) {
  await idle(tui, ">");
  tui.submit("/카톡");
  await idle(tui, "[카톡] >");
  tui.submit("엄마");
  await idle(tui, CHAT_PROMPT);
}

describe("multi-line input in a chat", () => {
  test("Shift+Enter breaks the line and Enter sends both lines as one message", async () => {
    const { adapters, sends } = recordingDemo();
    const tui = launch(adapters);
    await openMom(tui);
    tui.press("안녕");
    await tui.waitFor(() => tui.inputLine() === `${CHAT_PROMPT} 안녕`, "안녕");
    tui.press(KEYS.shiftEnter);
    await tui.waitFor(() => editorRows(tui).length === 2, "a second editor row");
    tui.press("잘 지내?");
    await tui.waitFor(() => tui.inputLine().endsWith("잘 지내?"), "the second line");
    expect(editorRows(tui)).toEqual([`${CHAT_PROMPT} 안녕`, `${INDENT}잘 지내?`]);

    tui.press(KEYS.enter);
    await tui.waitFor(() => transcript(tui).includes(" 잘 지내?"), "the user block");
    await idle(tui, CHAT_PROMPT);
    const lines = transcript(tui);
    const first = lines.indexOf(" 안녕");
    expect(lines.slice(first, first + 2)).toEqual([" 안녕", " 잘 지내?"]);
    const top = tui.screen.content().findIndex((line) => line.trimEnd() === " 안녕");
    for (const row of [top - 1, top, top + 1, top + 2]) {
      expect(tui.screen.cell(row, 0).background).toBe(USER_BG);
    }
    expect(lines.filter((line) => line.startsWith("나 ") && line.includes("지내"))).toEqual([]);
    expect(sends).toEqual(["안녕\n잘 지내?"]);

    tui.press(KEYS.up);
    await tui.waitFor(() => editorRows(tui).length === 2, "the recalled entry");
    expect(editorRows(tui)).toEqual([`${CHAT_PROMPT} 안녕`, `${INDENT}잘 지내?`]);
  });

  test("a raw chunk ending in Enter submits once: x\\r sends x, a\\rb\\r sends a and b together", async () => {
    const { adapters, sends } = recordingDemo();
    const tui = launch(adapters);
    await openMom(tui);
    tui.press("x\r");
    await tui.waitFor(() => sends.length === 1 && tui.inputLine() === CHAT_PROMPT, "x sent");
    tui.press("a\rb\r");
    await tui.waitFor(() => sends.length === 2 && tui.inputLine() === CHAT_PROMPT, "a/b sent");
    expect(sends).toEqual(["x", "a\nb"]);
  });

  test("//a, Shift+Enter, b sends /a and b as one message", async () => {
    const { adapters, sends } = recordingDemo();
    const tui = launch(adapters);
    await openMom(tui);
    tui.press("//a");
    await tui.waitFor(() => tui.inputLine().endsWith("//a"), "//a");
    tui.press(KEYS.shiftEnter);
    await tui.waitFor(() => editorRows(tui).length === 2, "a second editor row");
    tui.press(`b${KEYS.enter}`);
    await tui.waitFor(() => sends.length === 1, "the send");
    expect(sends).toEqual(["/a\nb"]);
  });
});

describe("keys that break the line instead of submitting", () => {
  test.each([
    ["Alt+Enter (kitty)", "\u001b[13;3u"],
    ["Alt+Enter (legacy)", "\u001b\r"],
    ["Ctrl+J (legacy)", "\n"],
    ["Ctrl+J (kitty)", "\u001b[106;5u"],
    ["Ctrl+Shift+Enter", "\u001b[13;6u"],
  ])("%s", async (_name, key) => {
    const tui = launch(recordingDemo().adapters);
    await idle(tui, ">");
    const before = transcript(tui);
    tui.press("a");
    await tui.waitFor(() => tui.inputLine() === "> a", "a");
    tui.press(key);
    await tui.waitFor(() => editorRows(tui).length === 2, "a second editor row");
    tui.press("b");
    await tui.waitFor(() => tui.inputLine() === "> a  b", "b on the second row");
    expect(editorRows(tui)).toEqual(["> a", "  b"]);
    expect(transcript(tui)).toEqual(before);
  });

  test("Enter right after a backslash removes it and breaks the line", async () => {
    const tui = launch(recordingDemo().adapters);
    await idle(tui, ">");
    tui.press("a\\");
    await tui.waitFor(() => tui.inputLine() === "> a\\", "a and the backslash");
    tui.press(KEYS.enter);
    await tui.waitFor(() => editorRows(tui).length === 2, "a second editor row");
    expect(editorRows(tui)).toEqual(["> a", ""]);
  });

  test("Ctrl+Enter submits like Enter", async () => {
    const tui = launch(recordingDemo().adapters);
    await idle(tui, ">");
    tui.press("a");
    await tui.waitFor(() => tui.inputLine() === "> a", "a");
    tui.press("\u001b[13;5u");
    await tui.waitFor(() => transcript(tui).includes(" a"), "the submitted block");
  });
});

describe("paste", () => {
  test.each([
    ["a bracketed paste", "\u001b[200~a\r\nb\u001b[201~"],
    ["a raw chunk", "a\rb"],
  ])("%s goes into the editor and the next Enter submits it once", async (_name, chunk) => {
    const tui = launch(recordingDemo().adapters);
    await idle(tui, ">");
    const before = transcript(tui);
    tui.press(chunk);
    await tui.waitFor(() => editorRows(tui).length === 2, "both pasted lines");
    expect(editorRows(tui)).toEqual(["> a", "  b"]);
    expect(transcript(tui)).toEqual(before);
    tui.press(KEYS.enter);
    await tui.waitFor(() => transcript(tui).includes(" b"), "the user block");
    const lines = transcript(tui);
    expect(lines.filter((line) => line === " a")).toHaveLength(1);
    expect(lines[lines.indexOf(" a") + 1]).toBe(" b");
  });
});

test("a bracketed paste ending in a line break still does not submit", async () => {
  const tui = launch(recordingDemo().adapters);
  await idle(tui, ">");
  const before = transcript(tui);
  tui.press("\u001b[200~a\r\n\u001b[201~");
  await tui.waitFor(() => editorRows(tui).length === 2, "the pasted line and its break");
  expect(editorRows(tui)).toEqual(["> a", ""]);
  expect(transcript(tui)).toEqual(before);
});

describe("commands stay single-line", () => {
  test("/검색 회식, Shift+Enter, x shows the notice and runs no search", async () => {
    const { adapters, searches } = recordingDemo();
    const tui = launch(adapters);
    await idle(tui, ">");
    tui.press("/검색 회식");
    await tui.waitFor(() => tui.inputLine() === "> /검색 회식", "the command");
    tui.press(KEYS.shiftEnter);
    await tui.waitFor(() => editorRows(tui).length === 2, "a second editor row");
    tui.press(`x${KEYS.enter}`);
    await tui.waitFor(() => transcript(tui).includes(MULTILINE_NOTICE), "the notice");
    expect(searches).toEqual([]);
    expect(tui.inputLine()).toBe(">");
  });
});

describe("received multi-line messages", () => {
  const seed = {
    kakao: [
      {
        title: "엄마",
        unread: 1,
        messages: [{ sender: "엄마", text: "첫 줄\n둘째 줄", minute: 2 }],
      },
      { title: "동생", unread: 0, messages: [{ sender: "동생", text: "응", minute: 1 }] },
    ],
  };

  test("show on separate rows in the chat, and stay on one row as a preview and a notification", async () => {
    const { adapters, emit } = seededAdapters(seed);
    const tui = launch(adapters);
    await idle(tui, ">");
    expect(transcript(tui)).toContain("1. [카톡] 엄마 (1) · 첫 줄 둘째 줄");
    tui.submit("/카톡");
    await idle(tui, "[카톡] >");
    tui.submit("엄마");
    await idle(tui, CHAT_PROMPT);
    const lines = transcript(tui);
    const first = lines.findIndex((line) => line.endsWith("  첫 줄"));
    expect(lines[first]).toMatch(/^엄마 \d\d:\d\d {2}첫 줄$/);
    expect(lines[first + 1]).toBe("둘째 줄");

    emit({
      type: "message",
      message: {
        service: "kakao",
        chatId: chatId("kakao-2"),
        id: messageId("kakao-2-new"),
        sender: "동생",
        fromMe: false,
        text: "나도\n갈래",
        sentAt: new Date("2026-12-15T21:31:00Z"),
      },
    });
    await tui.waitFor(
      () => transcript(tui).includes("[카톡 동생] 동생: 나도 갈래"),
      "the one-row notification",
    );
  });
});
