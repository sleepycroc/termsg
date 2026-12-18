import type { Adapter, AdapterContext, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { AdapterEvent, ChatId, Message, MessageId } from "../../core/types.ts";
import { igClient, type Fetch, type IgClient, type IgParams } from "./api.ts";
import { realWait, runPolling, type PollSchedule, type PollTiming } from "./poller.ts";
import { igSession, installUuid } from "./profile.ts";
import type { LiveMessage } from "./realtime/deltas.ts";
import {
  INSTAGRAM_REALTIME,
  RELOGIN_NOTICE,
  runRealtime,
  type RealtimeEndpoints,
} from "./realtime/supervisor.ts";
import { sendFailure, sendForm, sentItem } from "./send.ts";
import { createThreadStore } from "./store.ts";
import { parseInbox, parseThread, type IgInbox, type IgThread } from "./wire.ts";

export const INBOX_PATH = "/api/v1/direct_v2/inbox/";
const MAX_INBOX_PAGES = 5;
const INBOX_PAGE = { limit: 20, thread_message_limit: 5 } as const;
const THREAD_POLL_LIMIT = 20;

export interface InstagramOptions extends PollTiming {
  readonly fetch: Fetch;
  readonly inbox: PollSchedule;
  readonly thread: PollSchedule;
  /** Without it, messages arrive only by polling. */
  readonly realtime?: RealtimeEndpoints;
}

export const DEFAULT_INSTAGRAM_OPTIONS: InstagramOptions = {
  fetch: (request) => fetch(request),
  wait: realWait,
  random: Math.random,
  inbox: { intervalMs: 30_000, jitterMs: 10_000 },
  thread: { intervalMs: 10_000, jitterMs: 2_000 },
  realtime: INSTAGRAM_REALTIME,
};

export async function fetchInbox(client: IgClient, cursor?: string): Promise<IgInbox> {
  return parseInbox(
    await client.get(INBOX_PATH, cursor === undefined ? INBOX_PAGE : { ...INBOX_PAGE, cursor }),
  );
}

async function fetchThread(client: IgClient, id: ChatId, query: IgParams): Promise<IgThread> {
  return parseThread(
    await client.get(`/api/v1/direct_v2/threads/${encodeURIComponent(id)}/`, query),
  );
}

export function createInstagramAdapter(ctx: AdapterContext, options: InstagramOptions): Adapter {
  const session = igSession(ctx.credentials);
  /** The cursor for the items older than each page's oldest message; `null` once history ends. */
  const olderCursors = new Map<MessageId, string | null>();
  const listeners = new Set<(event: AdapterEvent) => void>();
  let openThread: ChatId | undefined;
  let polling: AbortController | undefined;
  let realtime: AbortController | undefined;

  const emit = (event: AdapterEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const report = (error: Error): void => emit({ type: "error", error });
  const client = igClient(session, options.fetch, (update) => {
    ctx.saveCredentials(update).catch(report);
  });
  const store = createThreadStore(session.dsUserId);
  const deliver = (messages: readonly Message[]): void => {
    for (const message of messages) emit({ type: "message", message });
  };

  const startPolling = (): AbortController => {
    const controller = new AbortController();
    const pollInbox = async (): Promise<void> => {
      const inbox = await fetchInbox(client);
      store.viewer(inbox.viewer);
      deliver(store.fresh(inbox.threads));
    };
    const pollThread = async (): Promise<void> => {
      if (openThread === undefined) return;
      deliver(store.fresh([await fetchThread(client, openThread, { limit: THREAD_POLL_LIMIT })]));
    };
    for (const job of [
      { schedule: options.inbox, tick: pollInbox, report },
      { schedule: options.thread, tick: pollThread, report },
    ]) {
      runPolling(job, options, controller.signal).catch(report);
    }
    return controller;
  };
  const stopPolling = (): void => {
    polling?.abort();
    polling = undefined;
  };

  const onMessages = (pushed: readonly LiveMessage[]): void => {
    const results = pushed.map((message) => store.live(message));
    deliver(results.flatMap((result) => (result.kind === "new" ? [result.message] : [])));
    if (results.some((result) => result.kind === "unknown")) {
      fetchInbox(client)
        .then((inbox) => {
          store.viewer(inbox.viewer);
          deliver(store.fresh(inbox.threads));
        })
        .catch(report);
    }
  };

  const startRealtime = (endpoints: RealtimeEndpoints): AbortController => {
    const controller = new AbortController();
    const hooks = {
      live: stopPolling,
      messages: onMessages,
      fallback: () => {
        polling ??= startPolling();
      },
      deauth: () => {
        stopPolling();
        report(new AdapterError("auth", RELOGIN_NOTICE));
      },
    };
    runRealtime(
      endpoints,
      session,
      { fetch: options.fetch, timing: options, hooks },
      controller.signal,
    ).catch(report);
    return controller;
  };
  const stopAll = (): void => {
    stopPolling();
    realtime?.abort();
    realtime = undefined;
  };

  return {
    async listChats() {
      const threads: IgThread[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_INBOX_PAGES; page += 1) {
        const inbox = await fetchInbox(client, cursor);
        store.viewer(inbox.viewer);
        threads.push(...inbox.threads);
        cursor = inbox.olderCursor;
        if (cursor === undefined) break;
      }
      return [...store.chats(threads)];
    },
    async fetchMessages(id: ChatId, page: MessagePage) {
      const cursor = page.before === undefined ? undefined : olderCursors.get(page.before);
      if (cursor === null) return [];
      if (page.before !== undefined && cursor === undefined) {
        throw new AdapterError("unavailable", "reopen the Instagram chat to load older messages");
      }
      const thread = await fetchThread(
        client,
        id,
        cursor === undefined ? { limit: page.limit } : { limit: page.limit, cursor },
      );
      const messages = store.page(thread);
      const oldest = messages[0];
      if (oldest !== undefined) olderCursors.set(oldest.id, thread.olderCursor ?? null);
      if (page.before === undefined) openThread = id;
      return [...messages];
    },
    async send(id: ChatId, text: string) {
      const uuid = session.profile === "web" ? undefined : await installUuid(ctx.stateDir);
      const form = sendForm(id, text, uuid);
      const body = await client
        .post("/api/v1/direct_v2/threads/broadcast/text/", form)
        .catch((error: unknown) => {
          throw sendFailure(error);
        });
      return store.sent(id, sentItem(body, { viewerPk: session.dsUserId, text }));
    },
    async search(query: string) {
      return [...store.search(query)];
    },
    subscribe(listener) {
      listeners.add(listener);
      if (options.realtime === undefined) polling ??= startPolling();
      else realtime ??= startRealtime(options.realtime);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stopAll();
      };
    },
    async close() {
      listeners.clear();
      stopAll();
    },
  };
}
