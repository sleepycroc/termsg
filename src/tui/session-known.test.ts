import { describe, expect, test } from "bun:test";
import type { Adapter } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { chatId, messageId, type AdapterEvent, type Chat } from "../core/types.ts";
import { createSession, demoServices, type Session } from "./session.ts";
import { demoWith, hasLine, texts, until } from "./session.test-support.ts";

const titles = (session: Session, service: "kakao" | "slack") => {
  const view = session.knownChats(service);
  return view.state === "ready" ? view.chats.map((chat) => chat.title) : view.state;
};

const offline = () => Promise.reject(new AdapterError("network", "offline"));

/** A slack adapter whose list calls are counted and answered by `answer`, call by call. */
function countedSlack(answer: (call: number) => Promise<Chat[]>) {
  let calls = 0;
  const adapters = demoWith("slack", {
    listChats: () => {
      calls += 1;
      return answer(calls);
    },
  });
  return { adapters, calls: () => calls };
}

describe("the chats a session knows", () => {
  test("the home timeline makes every listed service known, so no load is asked", async () => {
    const slack = countedSlack(() => Promise.resolve([]));
    const session = createSession(demoServices(slack.adapters));
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    expect(titles(session, "kakao")).toEqual(["엄마", "대학동기방", "김팀장"]);
    expect(titles(session, "slack")).toEqual([]);
    session.requestChats("slack");
    expect(slack.calls()).toBe(1);
    await session.close();
  });

  test("a service unknown after home loads once in the background, with no transcript output", async () => {
    const later = Promise.withResolvers<Chat[]>();
    const slack = countedSlack((call) => (call === 1 ? offline() : later.promise));
    const session = createSession(demoServices(slack.adapters));
    const home = await until(session, hasLine("[슬랙] network: offline"), "the slack error");
    expect(titles(session, "slack")).toBe("unknown");

    let published = 0;
    session.subscribe(() => (published += 1));
    session.requestChats("slack");
    session.requestChats("slack");
    expect(titles(session, "slack")).toBe("loading");
    expect([slack.calls(), published]).toEqual([2, 0]);

    const general: Chat = { service: "slack", id: chatId("C1"), title: "#general", unread: 0 };
    later.resolve([general]);
    await until(session, (s) => s !== home && titles(session, "slack") !== "loading", "the load");
    expect(titles(session, "slack")).toEqual(["#general"]);
    expect(session.snapshot().entries).toEqual(home.entries);
    await session.close();
  });

  test("a failed background load is not retried until the owner opens the service", async () => {
    let up = false;
    const slack = countedSlack(() => (up ? Promise.resolve([]) : offline()));
    const session = createSession(demoServices(slack.adapters));
    const home = await until(session, hasLine("[슬랙] network: offline"), "the slack error");
    session.requestChats("slack");
    await until(session, (s) => s !== home, "the failed load");
    expect(titles(session, "slack")).toBe("failed");
    session.requestChats("slack");
    expect(slack.calls()).toBe(2);

    session.submit("/슬랙");
    await until(
      session,
      (s) => texts(s).filter((t) => t === "[슬랙] network: offline").length === 2,
      "the second error",
    );
    expect(titles(session, "slack")).toBe("failed");
    up = true;
    session.submit("/슬랙");
    await until(session, () => titles(session, "slack") !== "failed", "the list");
    expect(titles(session, "slack")).toEqual([]);
    await session.close();
  });

  test("an incoming message updates its known chat, and opening it reads its unread", async () => {
    let deliver: (event: AdapterEvent) => void = () => {};
    const adapters = demoWith("kakao", {
      subscribe: (listener): ReturnType<Adapter["subscribe"]> => {
        deliver = listener;
        return () => {};
      },
    });
    const session = createSession(demoServices(adapters));
    await until(session, hasLine("1. [카톡] 엄마 (2) · 밥 먹었니"), "the home timeline");
    const sentAt = new Date("2026-12-15T21:00:00Z");
    const text = "김치 보냈어";
    deliver({
      type: "message",
      message: {
        service: "kakao",
        chatId: chatId("kakao-3"),
        id: messageId("n1"),
        sender: "김팀장",
        fromMe: false,
        text,
        sentAt,
      },
    });
    const view = session.knownChats("kakao");
    const boss =
      view.state === "ready" ? view.chats.find((chat) => chat.title === "김팀장") : undefined;
    expect(boss).toMatchObject({ unread: 1, lastMessage: { text } });

    session.submit("/카톡 엄마");
    await until(session, (s) => s.view.kind === "chat", "the 엄마 chat");
    const after = session.knownChats("kakao");
    const mom =
      after.state === "ready" ? after.chats.find((chat) => chat.title === "엄마") : undefined;
    expect(mom?.unread).toBe(0);
    await session.close();
  });
});
