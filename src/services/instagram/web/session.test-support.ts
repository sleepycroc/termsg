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
/** What a #97 login stores: the browser's hints with its page traits, and its header values. */
export const WEB_HINTS = {
  brands: [
    { brand: "Chromium", version: "140" },
    { brand: "Not/A)Brand", version: "8" },
  ],
  platform: "macOS",
  mobile: false,
  maxTouchPoints: 5,
  devicePixelRatio: 2,
  innerWidth: 1440,
  colorScheme: "dark",
};
export const WEB_VALUES = {
  navigationAccept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  fetchAccept: "*/*",
  acceptLanguage: "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
};
/** The credential fields a #97 login adds; a session stored before #97 has none of them. */
export const BROWSER_VALUES = {
  clientHints: JSON.stringify(WEB_HINTS),
  headerValues: JSON.stringify(WEB_VALUES),
};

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

/**
 * A browser login's session against the enforcing GraphQL mock; polling only, no socket. `stored`
 * replaces the credential fields a #97 login adds (`BROWSER_VALUES`), e.g. `{}` for an older one.
 */
export async function startWebSession(
  threads: MockThread[] = [bobThread()],
  stored: Credentials = BROWSER_VALUES,
): Promise<WebSession> {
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
    credentials: {
      ...COOKIES,
      userAgent: BROWSER_UA,
      deviceCookies: '{"mid":"mid-1"}',
      ...stored,
    },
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
