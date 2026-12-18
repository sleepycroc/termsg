import { afterEach, describe, expect, test } from "bun:test";
import { chatId } from "../../../core/types.ts";
import { eventLog } from "../mock.test-support.ts";
import {
  messageDelta,
  operation,
  type PushedMessage,
} from "../realtime/fake-gateway.test-support.ts";
import { startHarness, textOf, type Harness } from "../realtime/harness.test-support.ts";
import { BOB_THREAD, startWebSession, text, type WebSession } from "./session.test-support.ts";
import { BOB, OWNER } from "./slide-mock.test-support.ts";

const INBOX_MS = 30_000;
const THREAD_MS = 10_000;
const BROWSER = { userAgent: "Mozilla/5.0 QA-Browser/1.0" };

describe("polling a browser login's session", () => {
  let s: WebSession;
  afterEach(async () => {
    await s.stop();
  });

  test("runs one inbox query per poll; the first poll only sets the baseline", async () => {
    s = await startWebSession();
    const log = eventLog();
    s.adapter().subscribe(log.listener);
    await s.mock.waits.tick(INBOX_MS);
    expect(log.seen).toEqual([]);

    s.slide.threads[0]?.messages.push(text("n3", BOB.fbid, 3_000, "new"));
    await s.mock.waits.tick(INBOX_MS);

    expect(log.seen.map(textOf)).toEqual(["new"]);
    expect(s.slide.names()).toEqual(["PolarisDirectInboxQuery", "PolarisDirectInboxQuery"]);
    expect(s.mock.waits.isPending(THREAD_MS)).toBe(false);
  });

  test("reads the open thread in full when its last activity moved, and only then", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    await adapter.fetchMessages(chatId(BOB_THREAD), { limit: 20 });
    const log = eventLog();
    adapter.subscribe(log.listener);
    const burst = Array.from({ length: 7 }, (_, n) => text(`b${n}`, BOB.fbid, 3_000 + n, `b${n}`));
    s.slide.threads[0]?.messages.push(...burst);

    await s.mock.waits.tick(INBOX_MS);
    await s.mock.waits.tick(INBOX_MS);

    expect(log.seen.map(textOf)).toEqual(burst.map((m) => m.text ?? ""));
    expect(s.slide.names().filter((name) => name === "IGDThreadDetailQuery")).toHaveLength(2);
  });

  test("an inbox read between polls does not hide the open thread's move from the next poll", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    await adapter.fetchMessages(chatId(BOB_THREAD), { limit: 20 });
    const log = eventLog();
    adapter.subscribe(log.listener);
    await s.mock.waits.tick(INBOX_MS);
    const burst = Array.from({ length: 7 }, (_, n) => text(`c${n}`, BOB.fbid, 3_000 + n, `c${n}`));
    s.slide.threads[0]?.messages.push(...burst);

    await adapter.listChats();
    await s.mock.waits.tick(INBOX_MS);

    // The list read took in the inbox's five newest stubs; only the full read brings the older two.
    expect(log.seen.map(textOf)).toEqual(["c0", "c1"]);
    expect(s.slide.names().at(-1)).toBe("IGDThreadDetailQuery");
  });

  test("a thread that is not open yields the inbox's up-to-five newest messages", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    const log = eventLog();
    adapter.subscribe(log.listener);
    const burst = Array.from({ length: 7 }, (_, n) => text(`b${n}`, BOB.fbid, 3_000 + n, `b${n}`));
    s.slide.threads[0]?.messages.push(...burst);

    await s.mock.waits.tick(INBOX_MS);

    expect(log.seen.map(textOf)).toEqual(["b2", "b3", "b4", "b5", "b6"]);
    expect(s.slide.names()).not.toContain("IGDThreadDetailQuery");
  });
});

describe("realtime with a browser login's session", () => {
  let h: Harness;
  afterEach(async () => {
    await h.stop();
  });
  const push = (
    message: Partial<PushedMessage> & Pick<PushedMessage, "messageId" | "ms" | "text">,
  ) =>
    h.gateway.respond([
      operation.delta(messageDelta({ threadKey: "17840001", senderId: BOB.fbid, ...message })),
    ]);

  test("an echo of a message read over GraphQL is dropped, by message_id even at another ms", async () => {
    h = await startHarness(BROWSER);
    await h.openLive();
    const arrived = h.next();

    push({ messageId: "mid.old", ms: 1_001, text: "old" });
    push({ messageId: "mid.new", ms: 5_000, text: "new" });
    await arrived;
    await h.gateway.reached("ack", 3);

    expect(h.events.map(textOf)).toEqual(["new"]);
  });

  test("a stub without message_id and its delta are delivered once, by thread, sender and ms", async () => {
    h = await startHarness(BROWSER);
    h.slide?.threads[0]?.messages.push({ id: "77", sender: BOB.fbid, ms: 3_000, text: "stub" });
    await h.openLive();
    const arrived = h.next();

    push({ messageId: "mid.77", ms: 3_000, text: "stub" });
    push({ messageId: "mid.78", ms: 4_000, text: "after" });
    await arrived;
    await h.gateway.reached("ack", 3);

    expect(h.events.map(textOf)).toEqual(["after"]);
  });

  test("the owner's own pushed message is from the owner, through the page's IG_USER_EIMU", async () => {
    h = await startHarness(BROWSER);
    const [first] = h.slide?.threads ?? [];
    if (first !== undefined) h.slide?.threads.splice(0, 1, { ...first, noViewer: true });
    await h.openLive();
    const arrived = h.next();

    push({ senderId: OWNER.fbid, messageId: "mid.mine", ms: 6_000, text: "mine" });

    expect(await arrived).toMatchObject({
      type: "message",
      message: { fromMe: true, chatId: "17840001" },
    });
  });

  test("a message for an unknown thread reads the GraphQL inbox once to place it", async () => {
    h = await startHarness(BROWSER);
    await h.openLive();
    h.slide?.threads.push({
      id: "17840009",
      longId: "340282366841710300949128100000000009",
      users: [{ id: "333", fbid: "9333", username: "cy", fullName: "Cy" }],
      messages: [text("c1", "9333", 9_000, "first")],
    });
    const before = h.slide?.names().length ?? 0;
    const arrived = h.next();

    push({
      threadKey: "17840009",
      senderId: "9333",
      messageId: "mid.c1",
      ms: 9_000,
      text: "first",
    });

    expect(textOf(await arrived)).toBe("first");
    expect(h.slide?.names().slice(before)).toEqual(["PolarisDirectInboxQuery"]);
  });

  test("with the socket refused, a reply arrives by GraphQL polling", async () => {
    h = await startHarness(BROWSER);
    h.gateway.mode = "refuse";
    await h.adapter.listChats();
    h.subscribe();
    await h.gateway.reached("refused", 1);
    (await h.mock.waits.take(1_000))();
    await h.gateway.reached("refused", 2);
    (await h.mock.waits.take(2_000))();
    await h.gateway.reached("refused", 3);
    h.slide?.threads[0]?.messages.push(text("r1", BOB.fbid, 8_000, "polled reply"));
    const arrived = h.next();

    await h.mock.waits.tick(INBOX_MS);

    expect(textOf(await arrived)).toBe("polled reply");
  });
});
