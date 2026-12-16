import { afterEach, describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId } from "../../core/types.ts";
import { ME } from "./adapter.ts";
import { runCleanup, setup, MOM, SMS, ANY, GROUP, NAMED_GROUP } from "./adapter.test-support.ts";
import { appleNanos, attributedBody, type ChatDbFixture } from "./fixtures.test-support.ts";
import type { RunResult } from "./send.ts";

afterEach(runCleanup);

describe("imessage adapter", () => {
  test("lists chats for every guid prefix, newest first, with resolved titles", async () => {
    const chats = await setup().adapter.listChats();
    expect(chats.map((c) => [c.id, c.title, c.unread])).toEqual([
      [MOM, "엄마", 1],
      [ANY, "Jane Doe", 1],
      [GROUP, "엄마, Jane Doe", 0],
      [NAMED_GROUP, "가족", 0],
      [SMS, "+15550001111", 0],
    ]);
    expect(chats[0]?.lastMessage).toMatchObject({
      text: "밥 먹었니",
      sender: "엄마",
      fromMe: false,
    });
  });

  test("a group event newer than the last message does not hide it in the list", async () => {
    const { adapter, fixture } = setup();
    fixture.message({ chat: GROUP, date: appleNanos("2026-12-16T07:30:00Z") });
    const group = (await adapter.listChats()).find((c) => c.id === GROUP);
    expect(group?.lastMessage).toMatchObject({ text: "회의 시작", sender: "Jane Doe" });
  });

  test("fetches oldest first, decodes attributedBody-only rows and pages with before", async () => {
    const { adapter } = setup();
    const all = await adapter.fetchMessages(chatId(MOM), { limit: 10 });
    expect(all.map((m) => [m.sender, m.fromMe, m.text])).toEqual([
      ["엄마", false, "오늘 늦어?"],
      [ME, true, "응 조금"],
      ["엄마", false, "밥 먹었니"],
    ]);
    expect(all[0]?.sentAt.toISOString()).toBe("2026-12-16T09:00:00.000Z");
    const [, second] = all;
    if (second === undefined) throw new Error("expected two messages");
    const older = await adapter.fetchMessages(chatId(MOM), { limit: 10, before: second.id });
    expect(older.map((m) => m.text)).toEqual(["오늘 늦어?"]);
  });

  test("converts legacy second-based dates", async () => {
    const [sms] = await setup().adapter.fetchMessages(chatId(SMS), { limit: 1 });
    expect(sms?.sentAt.toISOString()).toBe("2025-12-09T19:06:40.000Z");
  });

  test("search matches text and decoded bodies, newest first", async () => {
    const { adapter, fixture } = setup();
    fixture.message({
      chat: GROUP,
      handle: "jane@example.com",
      body: attributedBody("밥 먹자"),
      date: appleNanos("2026-12-16T11:00:00Z"),
    });
    const hits = (await adapter.search?.("밥")) ?? [];
    expect(hits.map((m) => m.text)).toEqual(["밥 먹자", "밥 먹었니"]);
    expect(((await adapter.search?.("%")) ?? []).length).toBe(0);
  });

  test("send passes text and chat guid as osascript argv and returns the stored row", async () => {
    const calls: (readonly string[])[] = [];
    const written: { fixture?: ChatDbFixture } = {};
    const { adapter, fixture } = setup(async (argv): Promise<RunResult> => {
      calls.push(argv);
      written.fixture?.message({
        chat: SMS,
        fromMe: true,
        text: argv.at(-2) ?? "",
        date: appleNanos("2026-12-16T12:00:00Z"),
      });
      return { exitCode: 0, stderr: "" };
    });
    written.fixture = fixture;
    const text = '-e "quoted" & 끝';
    const sent = await adapter.send(chatId(SMS), text);
    expect(calls).toEqual([
      [
        "osascript",
        "-e",
        "on run argv",
        "-e",
        'tell application "Messages" to send (item 1 of argv) to chat id (item 2 of argv)',
        "-e",
        "end run",
        "--",
        text,
        SMS,
      ],
    ]);
    expect(sent).toMatchObject({ chatId: SMS, fromMe: true, sender: ME, text });
    expect(Number.isSafeInteger(Number(sent.id))).toBe(true);
  });

  test("send maps osascript failures to typed errors", async () => {
    const denied = setup(async () => ({
      exitCode: 1,
      stderr: "execution error: Not authorized to send Apple events to Messages. (-1743)",
    }));
    expect(await rejection(denied.adapter.send(chatId(SMS), "hi"))).toMatchObject({
      kind: "permission",
    });
    const failed = setup(async () => ({ exitCode: 1, stderr: "Can't get chat id" }));
    expect(await rejection(failed.adapter.send(chatId(SMS), "hi"))).toMatchObject({
      kind: "not_sent",
    });
  });
});
