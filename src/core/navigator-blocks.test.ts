import { describe, expect, test } from "bun:test";
import { feed, message, only, type } from "./fixtures.test-support.ts";
import type { NavigatorInput, Step } from "./navigation.ts";
import { home, mom } from "./navigator.test-support.ts";
import { messageId, type Message } from "./types.ts";

const history = (count: number): Message[] =>
  Array.from({ length: count }, (_, index) => message("kakao", mom.id, `m${index + 1}`, index + 1));

const loaded = (messages: readonly Message[]): NavigatorInput => ({
  kind: "messagesLoaded",
  service: "kakao",
  chatId: mom.id,
  messages,
});

const incoming = (event: Message, ownEcho = false): NavigatorInput => ({
  kind: "incoming",
  service: "kakao",
  event: { type: "message", message: event },
  ...(ownEcho ? { ownEcho: true } : {}),
});

const opened = (count: number): Step => feed(type(home(), "엄마"), loaded(history(count)));

const blocks = (step: Step) => only(step, "block");
const texts = (step: Step) => blocks(step).flatMap((block) => block.messages.map((m) => m.text));

const own = (text: string, minute: number, key = `own-${minute}`): Message => ({
  ...message("kakao", mom.id, text, minute, true),
  id: messageId(key),
});

describe("opening a chat", () => {
  test("prints the latest page as one untitled block under the header", () => {
    const step = feed(type(home(), "엄마"), loaded(history(10)));
    expect(blocks(step)).toHaveLength(1);
    expect(blocks(step)[0]?.title).toBeUndefined();
    expect(texts(step)).toEqual(history(10).map((m) => m.text));
  });

  test("an empty chat is an empty block", () => {
    expect(blocks(opened(0))).toEqual([
      { kind: "block", title: undefined, messages: [], failed: undefined },
    ]);
  });

  test("a message arriving before the page loads prints only once, inside the opening block", () => {
    const early = message("kakao", mom.id, "m11", 11);
    const waiting = feed(type(home(), "엄마"), incoming(early));
    expect(waiting.output).toEqual([]);
    const page = feed(waiting, loaded([...history(10), early]));
    expect(texts(page).filter((text) => text === "m11")).toHaveLength(1);
    const notYetLoaded = feed(type(home(), "엄마"), incoming(early), loaded(history(10)));
    expect(texts(notYetLoaded).at(-1)).toBe("m11");
  });

  test("a page for a chat the owner left is ignored", () => {
    const left = feed(type(home(), "엄마", "/홈"), loaded(history(3)));
    expect(blocks(left)).toEqual([]);
  });
});

describe("a send", () => {
  test("ends in a titled latest block whose last row is the returned message", () => {
    const sent = own("네 먹었어요", 50);
    const step = feed(type(opened(10), "네 먹었어요"), { kind: "sent", message: sent });
    const [block] = blocks(step);
    expect(block?.title).toEqual({ service: "kakao", chat: mom, older: undefined });
    expect(block?.messages).toHaveLength(10);
    expect(block?.messages.at(-1)).toEqual(sent);
  });

  const sendOrders: readonly (readonly [
    string,
    (sent: Message, echo: Message) => NavigatorInput[],
  ])[] = [
    [
      "the echo before sent",
      (sent, echo) => [incoming(echo, true), { kind: "sent", message: sent }],
    ],
    ["the echo after sent", (sent, echo) => [{ kind: "sent", message: sent }, incoming(echo)]],
    ["no echo", (sent) => [{ kind: "sent", message: sent }]],
  ];

  test.each(sendOrders)("keeps one copy of the sent message with %s", (_order, inputs) => {
    const sent = own("네 먹었어요", 50, "returned");
    const echo = own("네 먹었어요", 50, "echo-with-another-id");
    const settled = feed(type(opened(10), "네 먹었어요"), ...inputs(sent, echo));
    expect(settled.output.filter((out) => out.kind === "message")).toEqual([]);
    const next = feed(type(settled, "또"), { kind: "sent", message: own("또", 51) });
    expect(texts(next).filter((text) => text === "네 먹었어요")).toHaveLength(1);
    expect(blocks(next)[0]?.messages.find((m) => m.text === "네 먹었어요")).toEqual(sent);
  });

  test("a late echo is dropped once; the next same-text own message prints", () => {
    const sent = own("응", 50, "returned");
    const after = feed(type(opened(3), "응"), { kind: "sent", message: sent });
    const late = feed(after, incoming(own("응", 50, "late")));
    expect(late.output).toEqual([]);
    const phone = feed(late, incoming(own("응", 52, "phone")));
    expect(only(phone, "message").map((m) => m.message.text)).toEqual(["응"]);
  });

  test("the late-echo token is cleared by leaving the chat", () => {
    const sent = own("응", 50, "returned");
    const back = feed(type(opened(3), "응"), { kind: "sent", message: sent });
    const homeAgain = feed(type(back, "/홈"), { kind: "homeLoaded", chats: [mom], failures: [] });
    const reopened = feed(type(homeAgain, "엄마"), loaded(history(3)));
    const phone = feed(reopened, incoming(own("응", 52, "phone")));
    expect(only(phone, "message").map((m) => m.message.text)).toEqual(["응"]);
  });

  test("prints nothing once the owner has left the chat", () => {
    const sending = type(opened(3), "응", "/홈");
    const sent = feed(sending, { kind: "sent", message: own("응", 50) });
    expect(sent.output).toEqual([]);
  });

  test("a failed send prints the latest block ending in the unsent text, then the error", () => {
    const effect = { kind: "send", service: "kakao", chatId: mom.id, text: "응" } as const;
    const failure = { service: "kakao", kind: "network", message: "offline" } as const;
    const step = feed(type(opened(3), "응"), { kind: "effectFailed", effect, failure });
    expect(step.output).toEqual([
      {
        kind: "block",
        title: { service: "kakao", chat: mom, older: undefined },
        messages: history(3),
        failed: "응",
      },
      { kind: "error", failure },
    ]);
    const next = feed(type(step, "또"), { kind: "sent", message: own("또", 51) });
    expect(blocks(next)[0]?.failed).toBeUndefined();
    expect(texts(next)).not.toContain("응");
  });
});

test("an incoming message of the open chat prints one line and joins the next block", () => {
  const arrived = feed(opened(3), incoming(message("kakao", mom.id, "m4", 4)));
  expect(only(arrived, "message").map((m) => m.message.text)).toEqual(["m4"]);
  const sent = feed(type(arrived, "응"), { kind: "sent", message: own("응", 50) });
  expect(texts(sent)).toEqual(["m1", "m2", "m3", "m4", "응"]);
});
