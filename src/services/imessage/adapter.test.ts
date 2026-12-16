import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, type AdapterEvent } from "../../core/types.ts";
import { createImessageAdapter, ME } from "./adapter.ts";
import { ChatDb } from "./chatdb.ts";
import { loadContacts } from "./contacts.ts";
import {
  ChatDbFixture,
  appleNanos,
  attributedBody,
  contactsDb,
  tempDir,
} from "./fixtures.test-support.ts";
import type { RunResult, Runner } from "./send.ts";

const MOM = "iMessage;-;+821012345678";
const SMS = "SMS;-;+15550001111";
const ANY = "any;-;jane@example.com";
const GROUP = "iMessage;+;chat123456";
const NAMED_GROUP = "iMessage;+;chat777";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).toReversed()) fn();
});

function setup(run: Runner = async () => ({ exitCode: 0, stderr: "" })) {
  const dir = tempDir();
  const fixture = new ChatDbFixture(dir.path);
  const contactsPath = join(dir.path, "contacts.abcddb");
  contactsDb(contactsPath, [
    { first: "엄마", phones: ["010-1234-5678"] },
    { first: "Jane", last: "Doe", emails: ["jane@example.com"] },
  ]);
  fixture.chat(MOM, ["+821012345678"]);
  fixture.chat(SMS, ["+15550001111"]);
  fixture.chat(ANY, ["jane@example.com"]);
  fixture.chat(GROUP, ["+821012345678", "jane@example.com"]);
  fixture.chat(NAMED_GROUP, ["+15550001111"], "가족");
  fixture.message({
    chat: MOM,
    handle: "+821012345678",
    text: "오늘 늦어?",
    date: appleNanos("2026-12-16T09:00:00Z"),
  });
  fixture.message({
    chat: MOM,
    fromMe: true,
    text: "응 조금",
    date: appleNanos("2026-12-16T09:01:00Z"),
  });
  fixture.message({
    chat: MOM,
    handle: "+821012345678",
    body: attributedBody("밥 먹었니"),
    read: false,
    date: appleNanos("2026-12-16T09:05:00Z"),
  });
  fixture.message({
    chat: SMS,
    handle: "+15550001111",
    text: "Your code is 1234",
    date: 787_000_000,
  });
  fixture.message({
    chat: ANY,
    handle: "jane@example.com",
    text: "lunch?",
    read: false,
    date: appleNanos("2026-12-16T08:00:00Z"),
  });
  fixture.message({
    chat: GROUP,
    handle: "jane@example.com",
    text: "회의 시작",
    date: appleNanos("2026-12-16T07:00:00Z"),
  });
  fixture.message({
    chat: NAMED_GROUP,
    handle: "+15550001111",
    text: "주말에 봐",
    date: appleNanos("2026-12-15T07:00:00Z"),
  });

  let ticks: (() => void) | undefined;
  let stops = 0;
  const adapter = createImessageAdapter({
    db: new ChatDb(fixture.path),
    contacts: loadContacts([contactsPath], () => undefined),
    run,
    ticker: (tick) => {
      ticks = tick;
      return () => {
        stops += 1;
      };
    },
  });
  cleanup.push(
    () => dir.remove(),
    () => fixture.close(),
    () => void adapter.close(),
  );
  const tick = () => {
    if (ticks === undefined) throw new Error("ticker not started");
    ticks();
  };
  return { adapter, fixture, tick, stops: () => stops };
}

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

  test("polling emits only rows above the watermark, once each", async () => {
    const { adapter, fixture, tick, stops } = setup();
    const events: AdapterEvent[] = [];
    const unsubscribe = adapter.subscribe((event) => events.push(event));
    tick();
    expect(events).toEqual([]);

    fixture.message({
      chat: SMS,
      handle: "+15550001111",
      text: "new one",
      date: appleNanos("2026-12-16T10:00:00Z"),
    });
    fixture.message({
      chat: MOM,
      handle: "+821012345678",
      body: attributedBody("두번째"),
      date: appleNanos("2026-12-16T10:01:00Z"),
    });
    tick();
    tick();
    expect(
      events.map((e) => (e.type === "message" ? [e.message.chatId, e.message.text] : e.type)),
    ).toEqual([
      [SMS, "new one"],
      [MOM, "두번째"],
    ]);

    unsubscribe();
    expect(stops()).toBe(1);
  });

  test("re-subscribing keeps the watermark: no replay, nothing skipped", async () => {
    const { adapter, fixture, tick } = setup();
    const texts: string[] = [];
    const listener = (event: AdapterEvent) => {
      if (event.type === "message") texts.push(event.message.text);
    };
    const unsubscribe = adapter.subscribe(listener);
    fixture.message({ chat: SMS, handle: "+15550001111", text: "seen", date: 800_000_000 });
    tick();
    unsubscribe();

    fixture.message({ chat: SMS, handle: "+15550001111", text: "while away", date: 800_000_060 });
    adapter.subscribe(listener);
    tick();

    expect(texts).toEqual(["seen", "while away"]);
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
