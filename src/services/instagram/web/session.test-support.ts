import type { Adapter, AdapterContext, Credentials } from "../../../core/adapter.ts";
import { createInstagramAdapter, type InstagramOptions } from "../adapter.ts";
import {
  COOKIES,
  startInstagramMock,
  tempContext,
  type InstagramMock,
} from "../mock.test-support.ts";
import { createInstagramService } from "../service.ts";
import {
  BOB,
  installSlideMock,
  OWNER,
  type MockMessage,
  type MockThread,
  type SlideMock,
} from "./slide-mock.test-support.ts";

export const BROWSER_UA =
  "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";
export const BOB_THREAD = "340001";

export const text = (id: string, sender: string, ms: number, body: string): MockMessage => ({
  id,
  messageId: `mid.${id}`,
  sender,
  ms,
  text: body,
});

/** Bob's thread (short id 340001): Bob said "hi" at 1 s, the owner "yo" at 2 s. */
export const bobThread = (more: Partial<MockThread> = {}): MockThread => ({
  id: BOB_THREAD,
  longId: "340282366841710300949128100000340001",
  users: [BOB],
  messages: [text("n1", BOB.fbid, 1_000, "hi"), text("n2", OWNER.fbid, 2_000, "yo")],
  ...more,
});

export interface WebSession {
  readonly mock: InstagramMock;
  readonly slide: SlideMock;
  readonly ctx: AdapterContext & { cleanup(): Promise<void> };
  readonly saved: Credentials[];
  /** Everything the session wrote to `ctx.log`. */
  readonly logs: string[];
  adapter(options?: InstagramOptions): Adapter;
  verify(): Promise<{ readonly account: string }>;
  stop(): Promise<void>;
}

/** A browser login's session against the enforcing GraphQL mock; polling only, no socket. */
export async function startWebSession(threads: MockThread[] = [bobThread()]): Promise<WebSession> {
  const mock = startInstagramMock();
  const slide = installSlideMock(mock, threads);
  const temp = await tempContext();
  const saved: Credentials[] = [];
  const logs: string[] = [];
  const ctx = {
    ...temp,
    log: (line: string) => {
      logs.push(line);
    },
    credentials: { ...COOKIES, userAgent: BROWSER_UA, deviceCookies: '{"mid":"mid-1"}' },
    saveCredentials: async (update: Credentials) => {
      saved.push(update);
    },
  };
  const opened: Adapter[] = [];
  return {
    mock,
    slide,
    ctx,
    saved,
    logs,
    adapter(options = mock.options) {
      const adapter = createInstagramAdapter(ctx, options);
      opened.push(adapter);
      return adapter;
    },
    verify: () => createInstagramService(mock.options).verify(ctx),
    async stop() {
      for (const adapter of opened) await adapter.close();
      await mock.stop();
      await ctx.cleanup();
    },
  };
}
