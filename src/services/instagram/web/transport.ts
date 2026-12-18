import { AdapterError } from "../../../core/errors.ts";
import type { ChatId } from "../../../core/types.ts";
import type { PollSchedule } from "../poller.ts";
import type { IgSession } from "../profile.ts";
import { offlineThreadingId, sendFailure } from "../send.ts";
import type { IgTransport, Snapshot } from "../transport.ts";
import { child, isRecord, type IgThread, type IgUser, type JsonObject } from "../wire.ts";
import type { GraphqlClient } from "./graphql.ts";
import type { PageHolder } from "./page.ts";
import {
  INBOX_QUERY,
  inboxVariables,
  MESSAGES_QUERY,
  messagesVariables,
  SEND_TEXT_MUTATION,
  sendTextVariables,
  THREAD_QUERY,
  threadVariables,
} from "./protocol.ts";
import {
  MAILBOX,
  SENT,
  slideInbox,
  slideMessages,
  slideSent,
  slideThread,
  type WebThread,
} from "./slide-wire.ts";

interface WebSnapshot {
  readonly viewer: IgUser;
  readonly threads: readonly WebThread[];
}

const DETAIL = "get_slide_thread_nullable";
const MORE = "fetch__SlideThread";

const threadOf = (data: JsonObject, key: string): unknown =>
  child(data, key)["as_ig_direct_thread"];

/**
 * Web GraphQL for a browser login's session. Chat ids are short thread ids. The list is the
 * inbox's first page only. Each poll reads the inbox once; the open thread is read in full when its
 * last activity moved, and other threads yield the inbox's up-to-five stub messages.
 */
export function webTransport(deps: {
  readonly session: IgSession;
  readonly graphql: GraphqlClient;
  readonly pages: PageHolder;
  readonly inbox: PollSchedule;
}): IgTransport {
  const { session, graphql } = deps;
  const people = new Map<string, string>();
  const known = new Map<string, WebThread>();
  /** Last activity per thread as of its last full read; inbox reads never move it. */
  const fullyRead = new Map<string, number>();

  const learn = (thread: WebThread): void => {
    for (const user of thread.viewer === undefined
      ? thread.users
      : [...thread.users, thread.viewer]) {
      if (user.fbid !== undefined) people.set(user.fbid, user.pk);
    }
    known.set(thread.id, thread);
  };

  const refresh = async (): Promise<WebSnapshot> => {
    const page = await deps.pages.current();
    if (page.viewerEimu !== undefined) people.set(page.viewerEimu, session.dsUserId);
    const data = await graphql.run(
      INBOX_QUERY,
      (current) => inboxVariables(current.deviceId),
      (answer) => isRecord(answer[MAILBOX]),
    );
    if (!isRecord(data[MAILBOX])) {
      throw new AdapterError(
        "unavailable",
        `Instagram ${INBOX_QUERY.name} answered without the inbox`,
      );
    }
    const { threads } = slideInbox(data, people);
    for (const thread of threads) learn(thread);
    const named = threads.find((thread) => thread.viewer !== undefined)?.viewer;
    const fbid =
      threads.find((thread) => thread.viewer?.fbid !== undefined)?.viewer?.fbid ?? page.viewerEimu;
    const name = page.username ?? named?.name ?? session.dsUserId;
    const viewer =
      fbid === undefined ? { pk: session.dsUserId, name } : { pk: session.dsUserId, name, fbid };
    return { viewer, threads };
  };

  const detail = async (id: ChatId): Promise<IgThread> => {
    const data = await graphql.run(
      THREAD_QUERY,
      () => threadVariables(id),
      (answer) => isRecord(threadOf(answer, DETAIL)),
    );
    const thread = slideThread(child(data, DETAIL), people);
    if (thread === undefined) throw new AdapterError("unavailable", "Instagram returned no thread");
    learn(thread);
    fullyRead.set(thread.id, thread.activityMs);
    return thread;
  };
  const older = async (id: ChatId, cursor: string): Promise<IgThread> => {
    const base = known.get(id);
    if (base === undefined) {
      throw new AdapterError("unavailable", "reopen the Instagram chat to load older messages");
    }
    const data = await graphql.run(
      MESSAGES_QUERY,
      () => messagesVariables(id, cursor),
      (answer) => isRecord(threadOf(answer, MORE)),
    );
    const raw = threadOf(data, MORE);
    if (!isRecord(raw))
      throw new AdapterError("unavailable", "Instagram returned no older messages");
    const page = slideMessages(raw, people);
    const { id: threadId, title, users, unread } = base;
    return { id: threadId, key: threadId, title, users, unread, ...page };
  };

  return {
    listThreads: refresh,
    refresh,
    thread: (id, _limit, cursor) => (cursor === undefined ? detail(id) : older(id, cursor)),
    async send(id, text) {
      const variables = sendTextVariables(id, text, offlineThreadingId());
      const data = await graphql
        .run(
          SEND_TEXT_MUTATION,
          () => variables,
          (answer) => isRecord(answer[SENT]),
        )
        .catch((error: unknown) => {
          throw sendFailure(error);
        });
      const sent = slideSent(data);
      return { id: sent.id, userId: session.dsUserId, sentAt: sent.sentAt, text };
    },
    polls(openThread) {
      const tick = async (): Promise<Snapshot> => {
        const snapshot = await refresh();
        const open = openThread();
        const threads = await Promise.all(
          snapshot.threads.map(async (thread) => {
            const seen = fullyRead.get(thread.id);
            const moved = seen !== undefined && thread.activityMs > seen;
            return thread.id === open && moved ? detail(open) : thread;
          }),
        );
        return { ...snapshot, threads };
      };
      return [{ schedule: deps.inbox, tick }];
    },
  };
}
