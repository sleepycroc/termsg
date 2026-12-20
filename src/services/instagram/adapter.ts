import type { Adapter, AdapterContext, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { AdapterEvent, ChatId, Message, MessageId } from "../../core/types.ts";
import type { Fetch } from "./api.ts";
import { CHROME_WEB_FETCH, type WebFetch } from "./chrome/net.ts";
import { realWait, runPolling, type PollSchedule, type PollTiming } from "./poller.ts";
import type { LiveMessage } from "./realtime/deltas.ts";
import {
  INSTAGRAM_REALTIME,
  RELOGIN_NOTICE,
  runRealtime,
  type RealtimeEndpoints,
} from "./realtime/supervisor.ts";
import { createThreadStore } from "./store.ts";
import { openTransport, type Snapshot, type TransportOptions } from "./transport.ts";

export interface InstagramOptions extends PollTiming {
  /** The mobile REST profile's transport: always Bun `fetch`. */
  readonly restFetch: Fetch;
  /** A browser login's web traffic and realtime socket: the Chrome helper unless switched off. */
  readonly webFetch: WebFetch;
  readonly inbox: PollSchedule;
  readonly thread: PollSchedule;
  /** Without it, messages arrive only by polling. */
  readonly realtime?: RealtimeEndpoints;
}

export const DEFAULT_INSTAGRAM_OPTIONS: InstagramOptions = {
  restFetch: (request) => fetch(request),
  webFetch: CHROME_WEB_FETCH,
  wait: realWait,
  random: Math.random,
  inbox: { intervalMs: 30_000, jitterMs: 10_000 },
  thread: { intervalMs: 10_000, jitterMs: 2_000 },
  realtime: INSTAGRAM_REALTIME,
};

export const transportOptions = (options: InstagramOptions): TransportOptions => ({
  restFetch: options.restFetch,
  webFetch: options.webFetch,
  inbox: options.inbox,
  thread: options.thread,
  web: options.realtime,
});

export function createInstagramAdapter(ctx: AdapterContext, options: InstagramOptions): Adapter {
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
  const { cell, transport, pages, graphql, socket } = openTransport(
    ctx,
    transportOptions(options),
    report,
  );
  const store = createThreadStore(cell.get().dsUserId);
  const deliver = (messages: readonly Message[]): void => {
    for (const message of messages) emit({ type: "message", message });
  };
  const absorb = (snapshot: Snapshot | undefined): void => {
    if (snapshot === undefined) return;
    store.viewer(snapshot.viewer);
    deliver(store.fresh(snapshot.threads));
  };

  const startPolling = (): AbortController => {
    const controller = new AbortController();
    for (const poll of transport.polls(() => openThread)) {
      const job = { schedule: poll.schedule, tick: async () => absorb(await poll.tick()), report };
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
      transport.refresh().then(absorb).catch(report);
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
      endpoints.gateway,
      { cell, pages, graphql, timing: options, hooks, socket },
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
      const snapshot = await transport.listThreads();
      store.viewer(snapshot.viewer);
      return [...store.chats(snapshot.threads)];
    },
    async fetchMessages(id: ChatId, page: MessagePage) {
      const cursor = page.before === undefined ? undefined : olderCursors.get(page.before);
      if (cursor === null) return [];
      if (page.before !== undefined && cursor === undefined) {
        throw new AdapterError("unavailable", "reopen the Instagram chat to load older messages");
      }
      const thread = await transport.thread(id, page.limit, cursor);
      const messages = store.page(thread);
      const oldest = messages[0];
      if (oldest !== undefined) olderCursors.set(oldest.id, thread.olderCursor ?? null);
      if (page.before === undefined) openThread = id;
      return [...messages];
    },
    async send(id: ChatId, text: string) {
      return store.sent(id, await transport.send(id, text));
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
