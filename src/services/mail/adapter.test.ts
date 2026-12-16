import { describe, expect, test } from "bun:test";
import { simpleParser } from "mailparser";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId, type AdapterEvent } from "../../core/types.ts";
import { createMailAdapter } from "./adapter.ts";
import { ME, fakeSender, fakeStore, fixture, mailboxFixtures } from "./fakes.test-support.ts";

const ALICE = chatId("alice@example.com");

async function setup(savesSentCopies = false) {
  const fake = fakeStore(await mailboxFixtures(), savesSentCopies);
  const smtp = fakeSender();
  const adapter = createMailAdapter({ address: ME, store: fake.store, sender: smtp.sender });
  return { fake, smtp, adapter };
}

async function lastSent(smtp: ReturnType<typeof fakeSender>) {
  const mail = smtp.sent.at(-1);
  if (mail === undefined) throw new Error("nothing was sent");
  return { envelope: mail.envelope, parsed: await simpleParser(mail.source) };
}

describe("mail adapter", () => {
  test("groups INBOX and Sent into one chat per correspondent, newest first", async () => {
    const { adapter } = await setup();
    const chats = await adapter.listChats();
    expect(chats.map((c) => [c.id, c.title, c.unread])).toEqual([
      ["alice@example.com", "앨리스", 1],
      ["bob@example.org", "Bob Lee", 1],
      ["carol@example.net", "carol@example.net", 0],
    ]);
  });

  test("a received mail without From does not break the chat list", async () => {
    const mails = [...(await mailboxFixtures()), await fixture("inbox-no-from.eml", "inbox", 4)];
    const adapter = createMailAdapter({
      address: ME,
      store: fakeStore(mails, false).store,
      sender: fakeSender().sender,
    });
    expect((await adapter.listChats()).map((c) => String(c.id))).toEqual([
      "alice@example.com",
      "bob@example.org",
      "carol@example.net",
    ]);
  });

  test("a chat merges both mailboxes by date, oldest first", async () => {
    const { adapter } = await setup();
    const messages = await adapter.fetchMessages(ALICE, { limit: 10 });
    expect(messages.map((m) => [String(m.id), m.fromMe])).toEqual([
      ["<a1@example.com>", false],
      ["<m1@example.com>", true],
      ["<a2@example.com>", false],
    ]);
    const reply = messages[1];
    if (reply === undefined) throw new Error("expected the sent reply");
    const older = await adapter.fetchMessages(ALICE, { limit: 1, before: reply.id });
    expect(older.map((m) => String(m.id))).toEqual(["<a1@example.com>"]);
  });

  test("a reply carries Re:, In-Reply-To and References of the chat's latest mail", async () => {
    const { adapter, smtp } = await setup();
    await adapter.send(ALICE, "See you then");
    const { envelope, parsed } = await lastSent(smtp);
    expect(envelope).toEqual({ from: ME, to: "alice@example.com" });
    expect(parsed.subject).toBe("Re: 점심 확정");
    expect(parsed.inReplyTo).toBe("<a2@example.com>");
    expect(parsed.references).toEqual(["<a1@example.com>", "<m1@example.com>", "<a2@example.com>"]);
    expect(parsed.text?.trim()).toBe("See you then");
  });

  test("a first mail to a new address takes its subject from the first line", async () => {
    const { adapter, smtp } = await setup();
    const sent = await adapter.send(chatId("dave@example.com"), "Quick question\nAre you around?");
    const { parsed } = await lastSent(smtp);
    expect(parsed.subject).toBe("Quick question");
    expect(parsed.inReplyTo).toBeUndefined();
    expect(sent).toMatchObject({ chatId: "dave@example.com", fromMe: true });
    expect((await adapter.fetchMessages(sent.chatId, { limit: 5 })).map((m) => m.id)).toEqual([
      sent.id,
    ]);
  });

  test("appends the sent mail to Sent unless the server files it itself", async () => {
    const manual = await setup(false);
    await manual.adapter.send(ALICE, "hi");
    expect(manual.fake.appended).toEqual(manual.smtp.sent.map((mail) => mail.source));

    const gmail = await setup(true);
    await gmail.adapter.send(ALICE, "hi");
    expect(gmail.fake.appended).toEqual([]);
  });

  test("an IDLE arrival reaches subscribers until the last one unsubscribes", async () => {
    const { adapter, fake } = await setup();
    await adapter.listChats();
    const events: AdapterEvent[] = [];
    const unsubscribe = adapter.subscribe((event) => events.push(event));
    expect(fake.watching()).toBe(true);

    const arrived = new Promise<AdapterEvent>((resolve) => adapter.subscribe(resolve));
    fake.deliver(await fixture("inbox-carol-new.eml", "inbox", 9, false));
    expect(await arrived).toMatchObject({
      type: "message",
      message: { chatId: "carol@example.net", text: "Re: Slides\nGot them, thanks!" },
    });
    expect(events).toHaveLength(1);

    unsubscribe();
    expect(fake.watching()).toBe(true);
    const carol = (await adapter.listChats()).find((c) => c.id === "carol@example.net");
    expect(carol).toMatchObject({ title: "Carol Park", unread: 1 });
  });

  test("an IDLE connection failure reaches subscribers as an error event", async () => {
    const { adapter, fake } = await setup();
    const events: AdapterEvent[] = [];
    adapter.subscribe((event) => events.push(event));
    fake.fail(new AdapterError("network", "IDLE dropped"));
    expect(events).toMatchObject([{ type: "error", error: { kind: "network" } }]);
  });

  test("the watch stops with the last subscriber", async () => {
    const { adapter, fake } = await setup();
    const unsubscribe = adapter.subscribe(() => {});
    unsubscribe();
    expect(fake.watching()).toBe(false);
  });

  test("search returns matching mail newest first", async () => {
    const { adapter } = await setup();
    const hits = await adapter.search?.("Lunch on Friday");
    expect(hits?.map((m) => String(m.id))).toEqual(["<m1@example.com>", "<a1@example.com>"]);
  });

  test("an unknown chat fails with a typed error", async () => {
    const { adapter } = await setup();
    const failure = await rejection(
      adapter.fetchMessages(chatId("nobody@example.com"), { limit: 1 }),
    );
    expect(failure).toBeInstanceOf(AdapterError);
    expect(failure).toMatchObject({ kind: "unavailable" });
  });
});
