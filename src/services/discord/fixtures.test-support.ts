import type { Adapter, AdapterContext } from "../../core/adapter.ts";
import type { AdapterEvent } from "../../core/types.ts";

export const KIM = { id: "200", username: "kim", global_name: "김" };
export const GUILD = { id: "1", name: "서버" };

const EPOCH = Date.UTC(2026, 11, 16);

export function discordMessage(id: string, channel: string, author: object, content: string) {
  return {
    id,
    channel_id: channel,
    author,
    content,
    timestamp: new Date(EPOCH + Number(id) * 60_000).toISOString(),
  };
}

export function context(token: string, tokenType: string): AdapterContext {
  return {
    credentials: { token, tokenType },
    stateDir: "/nonexistent",
    log: () => undefined,
    oauth: {},
    saveCredentials: async () => {},
  };
}

export function listen(adapter: Adapter) {
  const events: AdapterEvent[] = [];
  let wake: () => void = () => undefined;
  const unsubscribe = adapter.subscribe((event) => {
    events.push(event);
    wake();
  });
  const next = (count: number) =>
    new Promise<AdapterEvent[]>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${count} events`)),
        2000,
      );
      wake = () => {
        if (events.length < count) return;
        clearTimeout(timer);
        resolve(events.slice(0, count));
      };
      wake();
    });
  return { events, next, unsubscribe };
}
