import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter, AdapterContext } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { chatId } from "../../core/types.ts";
import { createInstagramAdapter } from "./adapter.ts";
import {
  eventLog,
  inbox,
  startInstagramMock,
  tempContext,
  thread,
  type FakeItem,
  type InstagramMock,
} from "./mock.test-support.ts";
import { createInstagramService } from "./service.ts";

const INBOX = "/api/v1/direct_v2/inbox/";
const THREAD = "/api/v1/direct_v2/threads/T1/";
const SEND = "/api/v1/direct_v2/threads/broadcast/text/";
const INBOX_MS = 30_000;
const THREAD_MS = 10_000;

let mock: InstagramMock;
let ctx: AdapterContext & { cleanup(): Promise<void> };
let adapter: Adapter;

beforeEach(async () => {
  mock = startInstagramMock();
  ctx = await tempContext();
  adapter = createInstagramAdapter(ctx, mock.options);
});

afterEach(async () => {
  await adapter.close();
  await mock.stop();
  await ctx.cleanup();
});

const tick = (ms: number): Promise<void> => mock.waits.tick(ms);

describe("instagram polling", () => {
  test("emits each new item once across inbox polls, thread polls and own sends", async () => {
    const items: FakeItem[] = [{ id: "a", user: "222", second: 1, text: "old" }];
    mock.handle("GET", INBOX, () => inbox([thread("T1", items)]));
    mock.handle("GET", THREAD, () => ({ status: "ok", thread: thread("T1", items) }));
    mock.handle("POST", SEND, () => ({
      status: "ok",
      payload: { item_id: "s", timestamp: "4000000" },
    }));
    await adapter.listChats();
    await adapter.fetchMessages(chatId("T1"), { limit: 20 });
    const log = eventLog();
    adapter.subscribe(log.listener);

    items.push({ id: "b", user: "222", second: 2, text: "new in inbox" });
    await tick(INBOX_MS);
    await tick(THREAD_MS);
    items.push({ id: "c", user: "222", second: 3, text: "new in thread" });
    await tick(THREAD_MS);
    await adapter.send(chatId("T1"), "mine");
    items.push({ id: "s", user: "111", second: 4, text: "mine" });
    await tick(THREAD_MS);
    await tick(INBOX_MS);

    expect(log.seen.map((e) => (e.type === "message" ? e.message.text : e.error.message))).toEqual([
      "new in inbox",
      "new in thread",
    ]);
  });

  test("the first inbox poll before any listing reports nothing", async () => {
    mock.handle("GET", INBOX, () =>
      inbox([thread("T1", [{ id: "a", user: "222", second: 1, text: "x" }])]),
    );
    const log = eventLog();
    adapter.subscribe(log.listener);

    await tick(INBOX_MS);

    expect(log.seen).toEqual([]);
  });

  test("backs off exponentially on 429 and returns to the normal interval after a success", async () => {
    let calls = 0;
    mock.handle("GET", INBOX, () => {
      calls += 1;
      return calls <= 2 ? new Response("slow down", { status: 429 }) : inbox([]);
    });
    const log = eventLog();
    adapter.subscribe(log.listener);

    (await mock.waits.take(INBOX_MS))();
    (await mock.waits.take(2 * INBOX_MS))();
    (await mock.waits.take(4 * INBOX_MS))();
    await mock.waits.take(INBOX_MS);

    expect(calls).toBe(3);
    expect(log.seen.map((e) => (e.type === "error" ? e.error : undefined))).toEqual([
      expect.objectContaining({ kind: "rate_limited" }),
      expect.objectContaining({ kind: "rate_limited" }),
    ]);
  });

  test("checkpoint_required while polling reports auth and stops that poll", async () => {
    let calls = 0;
    mock.handle("GET", INBOX, () => {
      calls += 1;
      return Response.json({ status: "fail", message: "checkpoint_required" }, { status: 400 });
    });
    const reported = new Promise<Error>((resolve) => {
      adapter.subscribe((event) => {
        if (event.type === "error") resolve(event.error);
      });
    });

    (await mock.waits.take(INBOX_MS))();
    const error = await reported;

    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toMatchObject({ kind: "auth" });
    expect(mock.waits.isPending(INBOX_MS)).toBe(false);
    expect(calls).toBe(1);
  });

  test("search filters loaded threads by title and by recent item text", async () => {
    mock.handle("GET", INBOX, () =>
      inbox([
        thread("T1", [{ id: "a", user: "222", second: 1, text: "lunch at noon?" }]),
        thread("T2", [{ id: "b", user: "222", second: 2, text: "see you" }], {
          thread_title: "Lunch club",
        }),
        thread("T3", [{ id: "c", user: "222", second: 3, text: "nothing here" }]),
      ]),
    );
    await adapter.listChats();

    const hits = (await adapter.search?.("LUNCH")) ?? [];

    expect(hits.map((m) => [m.chatId, m.text])).toEqual([
      ["T2", "see you"],
      ["T1", "lunch at noon?"],
    ]);
  });

  test("verify reads the first inbox page and reports the viewer username", async () => {
    mock.handle("GET", INBOX, () => inbox([]));
    const service = createInstagramService(mock.options);

    expect(await service.verify(ctx)).toEqual({ account: "owner.ig" });
    expect(mock.requestsTo(INBOX)).toHaveLength(1);
  });
});
