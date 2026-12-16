import type { Effect, NavigatorInput, Output, Step } from "./navigation.ts";
import { reduce } from "./navigator.ts";
import { chatId, messageId, type Chat, type Message, type ServiceId } from "./types.ts";

const EPOCH = Date.UTC(2026, 11, 15);

export function message(
  service: ServiceId,
  chatKey: string,
  text: string,
  minute: number,
  fromMe = false,
): Message {
  return {
    service,
    chatId: chatId(chatKey),
    id: messageId(`${chatKey}@${minute}`),
    sender: fromMe ? "나" : chatKey,
    fromMe,
    text,
    sentAt: new Date(EPOCH + minute * 60_000),
  };
}

export function chat(service: ServiceId, title: string, unread: number, minute?: number): Chat {
  const id = chatId(`${service}:${title}`);
  return minute === undefined
    ? { service, id, title, unread }
    : { service, id, title, unread, lastMessage: message(service, id, `${title} 마지막`, minute) };
}

export function feed(from: Step, ...inputs: readonly NavigatorInput[]): Step {
  return inputs.reduce((current, input) => reduce(current.state, input), from);
}

export function type(from: Step, ...lines: readonly string[]): Step {
  return feed(from, ...lines.map((line): NavigatorInput => ({ kind: "line", line })));
}

export function only<K extends Output["kind"]>(
  step: Step,
  kind: K,
): readonly Extract<Output, { kind: K }>[] {
  return step.output.filter((out): out is Extract<Output, { kind: K }> => out.kind === kind);
}

export async function rejection(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

export function effectOf(step: Step): Effect | undefined {
  return step.effects[0];
}
