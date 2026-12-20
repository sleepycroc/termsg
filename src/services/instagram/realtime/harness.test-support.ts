import type { Adapter, AdapterContext } from "../../../core/adapter.ts";
import { chatId, type AdapterEvent, type ChatId, type Message } from "../../../core/types.ts";
import { createInstagramAdapter } from "../adapter.ts";
import type { WebFetch } from "../chrome/net.ts";
import {
  inbox,
  startInstagramMock,
  tempContext,
  thread,
  type InstagramMock,
} from "../mock.test-support.ts";
import { BOB, installSlideMock, type SlideMock } from "../web/slide-mock.test-support.ts";
import {
  inboxPage,
  mailboxAnswer,
  startFakeGateway,
  type FakeGateway,
} from "./fake-gateway.test-support.ts";

export const INBOX = "/api/v1/direct_v2/inbox/";
export const THREAD = "/api/v1/direct_v2/threads/T1/";
export const PAGE = "/direct/inbox/";
export const GRAPHQL = "/api/graphql";
export const MAILBOX_SEQ = 400n;

export interface Harness {
  readonly mock: InstagramMock;
  readonly gateway: FakeGateway;
  readonly ctx: AdapterContext & { cleanup(): Promise<void> };
  readonly adapter: Adapter;
  /** The chat `openLive` opens: T1 over REST, its short id 17840001 over GraphQL. */
  readonly chat: ChatId;
  /** The GraphQL mock, for a session with a browser UA. */
  readonly slide: SlideMock | undefined;
  readonly events: AdapterEvent[];
  next(): Promise<AdapterEvent>;
  /** Subscribes the listener that `events` and `next` read. */
  subscribe(): void;
  /** Lists the inbox, opens T1 and subscribes; resolves once the socket sent its sync request. */
  openLive(): Promise<void>;
  stop(): Promise<void>;
}

/** Thread T1 (key 17840001) with Bob (pk 222, fbid 9222); the owner is pk 111, fbid 9111. */
export async function startHarness(
  stored: Readonly<Record<string, string>> = {},
  switched?: (mockFetch: (request: Request) => Promise<Response>) => WebFetch,
): Promise<Harness> {
  const mock = startInstagramMock();
  const gateway = startFakeGateway();
  const temp = await tempContext();
  const ctx = { ...temp, credentials: { ...temp.credentials, ...stored } };
  const t1 = thread("T1", [{ id: "a", user: "222", second: 1, text: "old" }], {
    thread_v2_id: "17840001",
    users: [{ pk: 222, username: "bob", full_name: "Bob Kim", interop_messaging_user_fbid: 9222 }],
  });
  mock.handle("GET", INBOX, () => ({
    ...inbox([t1]),
    viewer: { pk: 111, username: "owner.ig", interop_messaging_user_fbid: 9111 },
  }));
  mock.handle("GET", THREAD, () => ({ status: "ok", thread: t1 }));
  mock.handle(
    "GET",
    PAGE,
    () => new Response(inboxPage(), { headers: { "content-type": "text/html" } }),
  );
  mock.handle("POST", GRAPHQL, () => new Response(mailboxAnswer(MAILBOX_SEQ)));
  const browser = stored["userAgent"]?.startsWith("Mozilla/") === true;
  const slide = browser
    ? installSlideMock(mock, [
        {
          id: "17840001",
          longId: "340282366841710300949128100000000001",
          users: [BOB],
          messages: [{ id: "a1", messageId: "mid.old", sender: BOB.fbid, ms: 1_000, text: "old" }],
        },
      ])
    : undefined;
  const chat = chatId(browser ? "17840001" : "T1");
  const adapter = createInstagramAdapter(ctx, {
    ...mock.options,
    ...(switched === undefined ? {} : { webFetch: switched(mock.fetch) }),
    realtime: {
      gateway: gateway.url,
      page: `https://www.instagram.com${PAGE}`,
      graphql: `https://www.instagram.com${GRAPHQL}`,
    },
  });
  const events: AdapterEvent[] = [];
  let waiting: ((event: AdapterEvent) => void)[] = [];
  const listener = (event: AdapterEvent): void => {
    events.push(event);
    const due = waiting;
    waiting = [];
    for (const resolve of due) resolve(event);
  };
  return {
    mock,
    gateway,
    ctx,
    adapter,
    chat,
    slide,
    events,
    next: () => new Promise((resolve) => waiting.push(resolve)),
    subscribe: () => {
      adapter.subscribe(listener);
    },
    async openLive() {
      await adapter.listChats();
      await adapter.fetchMessages(chat, { limit: 20 });
      adapter.subscribe(listener);
      await gateway.reached("sync", gateway.count("sync") + 1);
    },
    async stop() {
      await adapter.close();
      await gateway.stop();
      await mock.stop();
      await ctx.cleanup();
    },
  };
}

export const textOf = (event: AdapterEvent): string =>
  event.type === "message" ? event.message.text : `error: ${event.error.message}`;

export const messageOf = (event: AdapterEvent): Message | undefined =>
  event.type === "message" ? event.message : undefined;
