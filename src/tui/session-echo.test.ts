import { describe, expect, test } from "bun:test";
import { chatId, messageId, type AdapterEvent, type Message } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { createSession, demoServices } from "./session.ts";
import { demoWith, hasLine, ownMessage, texts, until } from "./session.test-support.ts";

describe("a send and its echo", () => {
  test("a send prints only its user block, even when the service echoes it first", async () => {
    const session = createSession(demoServices(createDemoAdapters(() => new Date(0))));
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    session.submit("엄마");
    await until(session, (s) => s.busy === "idle", "the chat to load");
    session.submit("안녕");
    const sent = await until(session, (s) => s.busy === "idle", "the send to settle");
    const lines = texts(sent);
    expect(lines.slice(lines.indexOf("USER 안녕"))).toEqual(["USER 안녕"]);
    await session.close();
  });

  test("the owner's message from another device appends as a message line", async () => {
    const listeners: ((event: AdapterEvent) => void)[] = [];
    const session = createSession(
      demoServices(
        demoWith("kakao", {
          subscribe: (listener) => {
            listeners.push(listener);
            return () => {};
          },
        }),
      ),
    );
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    session.submit("엄마");
    await until(session, (s) => s.busy === "idle", "the chat to load");
    for (const listener of listeners) {
      listener({
        type: "message",
        message: {
          service: "kakao",
          chatId: chatId("kakao-1"),
          id: messageId("kakao-1-phone"),
          sender: "나",
          fromMe: true,
          text: "폰에서 보냄",
          sentAt: new Date(0),
        },
      });
    }
    await until(session, (s) => texts(s).some((t) => t.endsWith("  폰에서 보냄")), "the message");
    await session.close();
  });

  test("a send the service does not echo prints only its user block", async () => {
    const session = createSession(
      demoServices(
        demoWith("kakao", {
          send: async (id, text) => ownMessage(id, text, "sent-quietly"),
        }),
      ),
    );
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    session.submit("엄마");
    await until(session, (s) => s.busy === "idle", "the chat to load");
    session.submit("안녕");
    const sent = await until(session, (s) => s.busy === "idle", "the send to settle");
    const lines = texts(sent);
    expect(lines.slice(lines.indexOf("USER 안녕"))).toEqual(["USER 안녕"]);
    expect(lines.filter((line) => /^나 .*안녕$/.test(line))).toEqual([]);
    await session.close();
  });

  test("while a send is pending, only the owner's message in that chat counts as its echo", async () => {
    const listeners: ((event: AdapterEvent) => void)[] = [];
    const release = Promise.withResolvers<void>();
    const session = createSession(
      demoServices(
        demoWith("kakao", {
          subscribe: (listener) => {
            listeners.push(listener);
            return () => {};
          },
          send: async (id, text) => {
            await release.promise;
            return ownMessage(id, text, "echo");
          },
        }),
      ),
    );
    const deliver = (message: Message) => {
      for (const listener of listeners) listener({ type: "message", message });
    };
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    session.submit("엄마");
    await until(session, (s) => s.busy === "idle", "the chat to load");
    session.submit("안녕");
    expect(session.snapshot().busy).toBe("sending");

    deliver({ ...ownMessage(chatId("kakao-1"), "안녕", "mom"), sender: "엄마", fromMe: false });
    deliver(ownMessage(chatId("kakao-2"), "안녕", "other-chat"));
    deliver(ownMessage(chatId("kakao-1"), "안녕", "echo"));
    release.resolve();
    const settled = await until(session, (s) => s.busy === "idle", "the send to settle");

    const lines = texts(settled);
    expect(
      lines.filter((line) => line.startsWith("엄마 ") && line.endsWith("  안녕")),
    ).toHaveLength(1);
    // The navigator prints nothing for the owner's message in another chat, so a guard that let it
    // claim the send would show here as the true echo printed as a message line.
    expect(lines.filter((line) => /^나 .*안녕$/.test(line))).toEqual([]);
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
            const echo = ownMessage(id, text.replaceAll("\n", "\r\n"), "echo");
            for (const listener of listeners) listener({ type: "message", message: echo });
            return echo;
          },
        }),
      ),
    );
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    session.submit("엄마");
    await until(session, (s) => s.busy === "idle", "the chat to load");
    session.submit("안녕\n잘 지내?");
    const sent = await until(session, (s) => s.busy === "idle", "the send to settle");
    const lines = texts(sent);
    expect(lines.slice(lines.indexOf("USER 안녕\n잘 지내?"))).toEqual(["USER 안녕\n잘 지내?"]);
    await session.close();
  });
});
