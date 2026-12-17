import type { Adapter } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import { messageId, type ChatId, type Message, type ServiceId } from "../core/types.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { Session, Snapshot } from "./session.ts";

const WAIT_MS = 2_000;

export function demoWith(service: ServiceId, override: Partial<Adapter>): AdapterMap {
  const adapters = new Map(createDemoAdapters(() => new Date(0)));
  const base = adapters.get(service);
  if (base === undefined) throw new Error(`no demo adapter for ${service}`);
  adapters.set(service, { ...base, ...override });
  return adapters;
}

export function until(session: Session, predicate: (s: Snapshot) => boolean, what: string) {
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

export const texts = (s: Snapshot) =>
  s.entries.flatMap((entry) => {
    if (entry.kind === "output") return entry.lines.map((line) => line.text);
    return entry.kind === "user" ? [`USER ${entry.text}`] : [];
  });
export const hasLine = (text: string) => (s: Snapshot) => texts(s).includes(text);

export const ownMessage = (id: ChatId, text: string, key: string): Message => ({
  service: "kakao",
  chatId: id,
  id: messageId(`${id}-${key}`),
  sender: "나",
  fromMe: true,
  text,
  sentAt: new Date(0),
});
