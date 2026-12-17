import { describe, expect, test } from "bun:test";
import type { Adapter } from "../core/adapter.ts";
import { chatId, messageId, type AdapterEvent, type Message } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { createSession, demoServices, type Session } from "./session.ts";
import { demoWith, hasLine, ownMessage, texts, until } from "./session.test-support.ts";

const MOM = chatId("kakao-1");
const ownLine = (text: string) => (line: string) =>
  new RegExp(`^나 \\d\\d:\\d\\d  ${text}$`).test(line);

async function inMom(session: Session) {
  await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
  session.submit("엄마");
  await until(session, (s) => s.busy === "idle", "the chat to load");
}

async function send(session: Session, text: string) {
  session.submit(text);
  const settled = await until(session, (s) => s.busy === "idle", `${text} to settle`);
  const lines = texts(settled);
  return lines.slice(lines.lastIndexOf(`USER ${text}`));
}

function echoing(sendWith: Adapter["send"]) {
  const listeners: ((event: AdapterEvent) => void)[] = [];
  const adapters = demoWith("kakao", {
    subscribe: (listener) => {
      listeners.push(listener);
      return () => {};
    },
    send: sendWith,
  });
  const deliver = (message: Message) => {
    for (const listener of listeners) listener({ type: "message", message });
  };
  return { session: createSession(demoServices(adapters)), deliver };
}

describe("a send and its echo", () => {
  test("a send prints its user block, then a latest block with the message exactly once", async () => {
    const session = createSession(demoServices(createDemoAdapters(() => new Date(0))));
    await inMom(session);
    const after = await send(session, "안녕");
    expect(after[1]).toBe("카톡 · 엄마");
    expect(after).toHaveLength(12);
    expect(ownLine("안녕")(after.at(-1) ?? "")).toBe(true);
    expect(texts(session.snapshot()).filter(ownLine("안녕"))).toHaveLength(1);
    await session.close();
  });

  test("the owner's message from another device appends as a message line", async () => {
    const { session, deliver } = echoing(async (id, text) => ownMessage(id, text, "sent"));
    await inMom(session);
    deliver(ownMessage(MOM, "폰에서 보냄", "phone"));
    await until(session, (s) => texts(s).some((t) => t.endsWith("  폰에서 보냄")), "the message");
    await session.close();
  });

  const orders = [
    ["before the send settles", "before"],
    ["after the send settles", "after"],
    ["never", "never"],
  ] as const;

  test.each(orders)("an echo with another id arriving %s leaves one copy", async (_when, order) => {
    const release = Promise.withResolvers<void>();
    const { session, deliver } = echoing(async (id, text) => {
      if (text === "네 먹었어요") await release.promise;
      return ownMessage(id, text, `returned-${text}`);
    });
    const echo = ownMessage(MOM, "네 먹었어요", "echo-with-another-id");
    await inMom(session);
    session.submit("네 먹었어요");
    if (order === "before") deliver(echo);
    release.resolve();
    await until(session, (s) => s.busy === "idle", "the send to settle");
    if (order === "after") deliver(echo);

    const lines = texts(session.snapshot());
    expect(lines.filter(ownLine("네 먹었어요"))).toHaveLength(1);
    const next = await send(session, "또");
    expect(next.filter(ownLine("네 먹었어요"))).toHaveLength(1);
    expect(texts(session.snapshot()).filter(ownLine("네 먹었어요"))).toHaveLength(2);
    await session.close();
  });

  test("while a send is pending, only the owner's message in that chat counts as its echo", async () => {
    const release = Promise.withResolvers<void>();
    const { session, deliver } = echoing(async (id, text) => {
      await release.promise;
      return ownMessage(id, text, "echo");
    });
    await inMom(session);
    session.submit("안녕");
    expect(session.snapshot().busy).toBe("sending");

    deliver({ ...ownMessage(MOM, "안녕", "mom"), sender: "엄마", fromMe: false });
    deliver(ownMessage(chatId("kakao-2"), "안녕", "other-chat"));
    deliver(ownMessage(MOM, "안녕", "echo"));
    release.resolve();
    const settled = await until(session, (s) => s.busy === "idle", "the send to settle");

    const lines = texts(settled);
    // 엄마's line prints as it arrives and again in the send's block.
    expect(lines.filter((line) => /^엄마 .*  안녕$/.test(line))).toHaveLength(2);
    // A guard that let the other chat's message claim the send would print the true echo as a
    // message line too, so the owner's 안녕 would show twice.
    expect(lines.filter(ownLine("안녕"))).toHaveLength(1);
    await session.close();
  });

  test("a multi-line send echoed with \\r\\n line breaks is still recognized as its echo", async () => {
    const listeners: ((event: AdapterEvent) => void)[] = [];
    const session = createSession(
      demoServices(
        demoWith("kakao", {
          subscribe: (listener) => {
            listeners.push(listener);
            return () => {};
          },
          send: async (id, text) => {
            const echo: Message = {
              ...ownMessage(id, text.replaceAll("\n", "\r\n"), "echo"),
              id: messageId("kakao-1-echo-crlf"),
            };
            for (const listener of listeners) listener({ type: "message", message: echo });
            return ownMessage(id, text, "returned");
          },
        }),
      ),
    );
    await inMom(session);
    const after = await send(session, "안녕\n잘 지내?");
    expect(after.filter((line) => /^나 .*안녕/.test(line))).toEqual([
      expect.stringMatching(/^나 \d\d:\d\d {2}안녕\n잘 지내\?$/),
    ]);
    await session.close();
  });
});
