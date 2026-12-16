import type { Adapter } from "../../core/adapter.ts";
import { createDiscordAdapter } from "./adapter.ts";
import { KIM, discordMessage, type listen } from "./fixtures.test-support.ts";
import {
  ME,
  json,
  startMockDiscord,
  type MockDiscord,
  type ReceivedFrame,
} from "./mock.test-support.ts";

let mock: MockDiscord | undefined;
let adapter: Adapter | undefined;

export function connect(tokenType: "bot" | "user") {
  const server = startMockDiscord({ "GET /users/@me": () => json(ME) });
  mock = server;
  const created = createDiscordAdapter({ token: "tok", tokenType }, server.endpoints());
  adapter = created;
  return { server, adapter: created };
}

export async function disconnect() {
  await adapter?.close();
  await mock?.stop();
  adapter = undefined;
  mock = undefined;
}

export const op = (code: number) => (frame: ReceivedFrame) => frame.op === code;

export async function firstFrame(
  server: MockDiscord,
  what: string,
  code: number,
): Promise<ReceivedFrame> {
  const [frame] = await server.frames(what, op(code));
  if (frame === undefined) throw new Error(`no ${what}`);
  return frame;
}

export async function deliverMessage(
  server: MockDiscord,
  events: ReturnType<typeof listen>,
  count: number,
) {
  server.dispatch("MESSAGE_CREATE", discordMessage(String(count), "11", KIM, `hi ${count}`));
  return events.next(count);
}
