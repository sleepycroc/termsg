import { describe, expect, test } from "bun:test";
import type { Adapter } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import {
  chatId,
  messageId,
  type AdapterEvent,
  type ChatId,
  type Message,
  type ServiceId,
} from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { createSession, type Session, type Snapshot } from "./session.ts";

const WAIT_MS = 2_000;

function demoWith(service: ServiceId, override: Partial<Adapter>): AdapterMap {
  const adapters = new Map(createDemoAdapters(() => new Date(0)));
  const base = adapters.get(service);
  if (base === undefined) throw new Error(`no demo adapter for ${service}`);
  adapters.set(service, { ...base, ...override });
  return adapters;
}

function until(session: Session, predicate: (s: Snapshot) => boolean, what: string) {
  return new Promise<Snapshot>((resolve, reject) => {
    const check = () => {
      if (!predicate(session.snapshot())) return;
      done();
      resolve(session.snapshot());
    };
    const timer = setTimeout(() => {
      done();
      reject(new Error(`timed out waiting for ${what}`));
    }, WAIT_MS);
    const unsubscribe = session.subscribe(check);
    const done = () => {
      clearTimeout(timer);
      unsubscribe();
    };
    check();
  });
}

const texts = (s: Snapshot) =>
  s.entries.flatMap((entry) => {
    if (entry.kind === "output") return entry.lines.map((line) => line.text);
    return entry.kind === "user" ? [`USER ${entry.text}`] : [];
  });
const hasLine = (text: string) => (s: Snapshot) => texts(s).includes(text);

const ownMessage = (id: ChatId, text: string, key: string): Message => ({
  service: "kakao",
  chatId: id,
  id: messageId(`${id}-${key}`),
  sender: "나",
  fromMe: true,
  text,
  sentAt: new Date(0),
});

describe("createSession", () => {
  test("two failing adapters both print their error and the others still load", async () => {
    const adapters = new Map(
      demoWith("slack", {
        listChats: () => Promise.reject(new AdapterError("network", "offline")),
      }),
    );
    const mail = adapters.get("mail");
    if (mail === undefined) throw new Error("no demo mail adapter");
    adapters.set("mail", {
      ...mail,
      listChats: () => Promise.reject(new AdapterError("auth", "expired")),
    });
    const session = createSession(adapters);
    const home = await until(session, hasLine("[슬랙] network: offline"), "the slack error");
    expect(texts(home)).toContain("[메일] auth: expired");
    expect(texts(home)).toContain("1. [카톡] 엄마 (2) · 밥 먹었니");

    session.submit("/카톡");
    await until(session, hasLine("1. 엄마 (2) · 밥 먹었니"), "the kakao list");
    await session.close();
  });

  test("an adapter throwing a non-AdapterError prints the error and keeps running", async () => {
    const session = createSession(
      demoWith("mail", { listChats: () => Promise.reject(new TypeError("boom")) }),
    );
    await until(session, hasLine("오류: boom"), "the unexpected error line");
    session.submit("/카톡");
    await until(session, hasLine("1. 엄마 (2) · 밥 먹었니"), "the kakao list");
    await session.close();
  });

  test("subscribe throwing a non-AdapterError prints the error and the rest still close", async () => {
    let closed = 0;
    const session = createSession(
      demoWith("mail", {
        subscribe: () => {
          throw new TypeError("no socket");
        },
        close: async () => {
          closed += 1;
        },
      }),
    );
    await until(session, hasLine("오류: no socket"), "the subscribe error line");
    session.submit("/카톡");
    await until(session, hasLine("1. 엄마 (2) · 밥 먹었니"), "the kakao list");
    await session.close();
    expect(closed).toBe(1);
  });

  test("a message for a chat that is not open is one notification line", async () => {
    const listeners: ((event: AdapterEvent) => void)[] = [];
    const session = createSession(
      demoWith("slack", {
        subscribe: (listener) => {
          listeners.push(listener);
          return () => {};
        },
      }),
    );
    await until(session, hasLine("9. [슬랙] #dev · 배포 끝났어요"), "the home timeline");
    for (const listener of listeners) {
      listener({
        type: "message",
        message: {
          service: "slack",
          chatId: chatId("slack-2"),
          id: messageId("slack-2-new"),
          sender: "김팀장",
          fromMe: false,
          text: "리뷰 부탁해요",
          sentAt: new Date(0),
        },
      });
    }
    await until(session, hasLine("[슬랙 #dev] 김팀장: 리뷰 부탁해요"), "the notification");
    await session.close();
  });

  test("shows loading while an effect runs and the prompt follows the view", async () => {
    const release = Promise.withResolvers<void>();
    const session = createSession(
      demoWith("kakao", {
        listChats: async () => {
          await release.promise;
          return [];
        },
      }),
    );
    expect(session.snapshot().busy).toBe("loading");
    release.resolve();
    const loaded = await until(session, (s) => s.busy === "idle", "loading to finish");
    expect(loaded.prompt).toBe(">");
    session.submit("/카톡");
    expect(session.snapshot().prompt).toBe("[카톡] >");
    await until(session, hasLine("대화가 없어요."), "the empty kakao list");
    await session.close();
  });

  test("a pending send shows as sending, not loading, until it settles", async () => {
    const release = Promise.withResolvers<void>();
    const base = createDemoAdapters(() => new Date(0)).get("kakao");
    if (base === undefined) throw new Error("no demo kakao adapter");
    const session = createSession(
      demoWith("kakao", {
        send: async (id, text) => {
          await release.promise;
          return base.send(id, text);
        },
      }),
    );
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    session.submit("엄마");
    await until(session, (s) => s.busy === "idle", "the chat to load");
    session.submit("안녕");
    expect(session.snapshot().busy).toBe("sending");
    release.resolve();
    await until(session, (s) => s.busy === "idle", "the send to settle");
    await session.close();
  });

  test("a send prints only its user block, even when the service echoes it first", async () => {
    const session = createSession(createDemoAdapters(() => new Date(0)));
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
      demoWith("kakao", {
        subscribe: (listener) => {
          listeners.push(listener);
          return () => {};
        },
      }),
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
      demoWith("kakao", {
        send: async (id, text) => ownMessage(id, text, "sent-quietly"),
      }),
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

  test("close unsubscribes and closes every adapter", async () => {
    let closed = 0;
    let unsubscribed = 0;
    const adapters = new Map(
      [...createDemoAdapters()].map(([service, adapter]): [ServiceId, Adapter] => [
        service,
        {
          ...adapter,
          subscribe: () => () => {
            unsubscribed += 1;
          },
          close: async () => {
            closed += 1;
          },
        },
      ]),
    );
    const session = createSession(adapters);
    await session.close();
    expect({ closed, unsubscribed }).toEqual({ closed: 6, unsubscribed: 6 });
  });
});
