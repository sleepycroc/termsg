import { describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { SERVICE_IDS, chatId, type AdapterEvent, type Chat } from "../../core/types.ts";
import { createDemoAdapters } from "./adapter.ts";

const SENT_AT = new Date("2026-12-16T12:00:00+09:00");

function demo() {
  const adapters = createDemoAdapters(() => SENT_AT);
  const kakao = adapters.get("kakao");
  if (kakao === undefined) throw new Error("demo kakao adapter missing");
  return { adapters, kakao };
}

async function chatNamed(chats: Promise<Chat[]>, title: string): Promise<Chat> {
  const found = (await chats).find((c) => c.title === title);
  if (found === undefined) throw new Error(`demo chat ${title} missing`);
  return found;
}

describe("demo adapters", () => {
  test("cover every service with chats whose last message is set", async () => {
    const { adapters } = demo();
    expect([...adapters.keys()]).toEqual([...SERVICE_IDS]);
    for (const adapter of adapters.values()) {
      const chats = await adapter.listChats();
      expect(chats.length).toBeGreaterThan(0);
      for (const c of chats) expect(c.lastMessage?.chatId).toBe(c.id);
    }
  });

  test("kakao has the sample chats", async () => {
    const titles = (await demo().kakao.listChats()).map((c) => c.title);
    expect(titles).toEqual(expect.arrayContaining(["엄마", "대학동기방", "김팀장"]));
  });

  test("data is deterministic across instances", async () => {
    expect(await demo().kakao.listChats()).toEqual(await demo().kakao.listChats());
  });

  test("fetchMessages pages oldest first", async () => {
    const { kakao } = demo();
    const mom = await chatNamed(kakao.listChats(), "엄마");
    const all = await kakao.fetchMessages(mom.id, { limit: 50 });
    expect(all).toHaveLength(25);
    expect(all.map((m) => m.text).slice(0, 2)).toEqual(["일어났니", "네 일어났어요"]);
    expect(all.map((m) => m.text).slice(-3)).toEqual(["오늘 늦어요", "알겠어", "밥 먹었니"]);
    const times = all.map((m) => m.sentAt.getTime());
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    const latest = await kakao.fetchMessages(mom.id, { limit: 2 });
    expect(latest.map((m) => m.text)).toEqual(["알겠어", "밥 먹었니"]);
    const [oldestShown] = latest;
    if (oldestShown === undefined) throw new Error("expected a page");
    const older = await kakao.fetchMessages(mom.id, { limit: 2, before: oldestShown.id });
    expect(older.map((m) => m.text)).toEqual(["저녁은 집에서 먹어", "오늘 늦어요"]);
    const first = all[0];
    if (first === undefined) throw new Error("expected the oldest message");
    expect(await kakao.fetchMessages(mom.id, { limit: 2, before: first.id })).toEqual([]);
  });

  test("send appends, stamps the clock and notifies subscribers until unsubscribed", async () => {
    const { kakao } = demo();
    const mom = await chatNamed(kakao.listChats(), "엄마");
    const events: AdapterEvent[] = [];
    const unsubscribe = kakao.subscribe((event) => events.push(event));

    const sent = await kakao.send(mom.id, "응 먹었어");
    expect(sent).toMatchObject({ fromMe: true, text: "응 먹었어", sentAt: SENT_AT });
    expect(events).toEqual([{ type: "message", message: sent }]);
    expect((await kakao.fetchMessages(mom.id, { limit: 1 }))[0]).toEqual(sent);

    unsubscribe();
    await kakao.send(mom.id, "또");
    expect(events).toHaveLength(1);
  });

  test("search finds matching messages", async () => {
    const hits = (await demo().kakao.search?.("회식")) ?? [];
    expect(hits.map((m) => m.text)).toEqual(["이번주 금요일 회식 어때?"]);
  });

  test("unknown chats fail with typed errors", async () => {
    const { kakao } = demo();
    const missing = chatId("nope");
    expect(await rejection(kakao.fetchMessages(missing, { limit: 1 }))).toBeInstanceOf(
      AdapterError,
    );
    expect(await rejection(kakao.send(missing, "hi"))).toMatchObject({ kind: "not_sent" });
  });
});
