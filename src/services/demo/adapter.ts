import type { Adapter, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import {
  SERVICE_IDS,
  chatId,
  messageId,
  type AdapterEvent,
  type Chat,
  type ChatId,
  type Message,
  type ServiceId,
} from "../../core/types.ts";
import { DEMO_EPOCH, DEMO_SEED, ME, type SeedChat } from "./data.ts";

export type Clock = () => Date;

interface Thread {
  readonly chat: Chat;
  readonly messages: Message[];
}

function seedThreads(service: ServiceId, seed: readonly SeedChat[]): Map<ChatId, Thread> {
  return new Map(
    seed.map((entry, chatIndex): [ChatId, Thread] => {
      const id = chatId(`${service}-${chatIndex + 1}`);
      const messages = entry.messages.map((m, index): Message => ({
        service,
        chatId: id,
        id: messageId(`${id}-${index + 1}`),
        sender: m.sender,
        fromMe: m.sender === ME,
        text: m.text,
        sentAt: new Date(DEMO_EPOCH.getTime() + m.minute * 60_000),
      }));
      return [id, { chat: { service, id, title: entry.title, unread: entry.unread }, messages }];
    }),
  );
}

export function createDemoAdapter(
  service: ServiceId,
  seed: readonly SeedChat[],
  now: Clock,
): Adapter {
  const threads = seedThreads(service, seed);
  const listeners = new Set<(event: AdapterEvent) => void>();
  let sentCount = 0;

  const thread = (id: ChatId): Thread | undefined => threads.get(id);

  return {
    async listChats() {
      return [...threads.values()].map(({ chat, messages }) => {
        const last = messages.at(-1);
        return last === undefined ? chat : { ...chat, lastMessage: last };
      });
    },
    async fetchMessages(id: ChatId, page: MessagePage) {
      const found = thread(id);
      if (found === undefined) throw new AdapterError("unavailable", `no such chat: ${id}`);
      const end =
        page.before === undefined
          ? found.messages.length
          : found.messages.findIndex((m) => m.id === page.before);
      return end < 0 ? [] : found.messages.slice(Math.max(0, end - page.limit), end);
    },
    async send(id: ChatId, text: string) {
      const found = thread(id);
      if (found === undefined) throw new AdapterError("not_sent", `no such chat: ${id}`);
      sentCount += 1;
      const message: Message = {
        service,
        chatId: id,
        id: messageId(`${id}-sent-${sentCount}`),
        sender: ME,
        fromMe: true,
        text,
        sentAt: now(),
      };
      found.messages.push(message);
      for (const listener of listeners) listener({ type: "message", message });
      return message;
    },
    async search(query: string) {
      const needle = query.toLowerCase();
      return [...threads.values()]
        .flatMap(({ messages }) => messages)
        .filter((m) => m.text.toLowerCase().includes(needle))
        .toSorted((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async close() {
      listeners.clear();
    },
  };
}

export function createDemoAdapters(now: Clock = () => new Date()): ReadonlyMap<ServiceId, Adapter> {
  return new Map(
    SERVICE_IDS.map((service) => [service, createDemoAdapter(service, DEMO_SEED[service], now)]),
  );
}
