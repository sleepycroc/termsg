import type { ChatId } from "../../core/types.ts";
import type { IgClient, IgParams } from "./api.ts";
import type { PollSchedule } from "./poller.ts";
import { installUuid, type IgSession } from "./profile.ts";
import { sendFailure, sendForm, sentItem } from "./send.ts";
import type { IgTransport } from "./transport.ts";
import { parseInbox, parseThread, type IgInbox, type IgThread } from "./wire.ts";

export const INBOX_PATH = "/api/v1/direct_v2/inbox/";
const MAX_INBOX_PAGES = 5;
const INBOX_PAGE = { limit: 20, thread_message_limit: 5 } as const;
const THREAD_POLL_LIMIT = 20;

async function fetchInbox(client: IgClient, cursor?: string): Promise<IgInbox> {
  return parseInbox(
    await client.get(INBOX_PATH, cursor === undefined ? INBOX_PAGE : { ...INBOX_PAGE, cursor }),
  );
}

async function fetchThread(client: IgClient, id: ChatId, query: IgParams): Promise<IgThread> {
  return parseThread(
    await client.get(`/api/v1/direct_v2/threads/${encodeURIComponent(id)}/`, query),
  );
}

/** Direct v2 REST on the mobile host, for a manual-entry session. */
export function restTransport(deps: {
  readonly session: IgSession;
  readonly client: IgClient;
  readonly stateDir: string;
  readonly schedules: { readonly inbox: PollSchedule; readonly thread: PollSchedule };
}): IgTransport {
  const { client } = deps;
  const refresh = () => fetchInbox(client);
  const thread = (id: ChatId, limit: number, cursor: string | undefined) =>
    fetchThread(client, id, cursor === undefined ? { limit } : { limit, cursor });

  return {
    async listThreads() {
      const threads: IgThread[] = [];
      let viewer: IgInbox["viewer"];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_INBOX_PAGES; page += 1) {
        const inbox = await fetchInbox(client, cursor);
        viewer ??= inbox.viewer;
        threads.push(...inbox.threads);
        cursor = inbox.olderCursor;
        if (cursor === undefined) break;
      }
      return viewer === undefined ? { threads } : { viewer, threads };
    },
    refresh,
    thread,
    async send(id, text) {
      const form = sendForm(id, text, await installUuid(deps.stateDir));
      const body = await client
        .post("/api/v1/direct_v2/threads/broadcast/text/", form)
        .catch((error: unknown) => {
          throw sendFailure(error);
        });
      return sentItem(body, { viewerPk: deps.session.dsUserId, text });
    },
    polls(openThread) {
      return [
        { schedule: deps.schedules.inbox, tick: refresh },
        {
          schedule: deps.schedules.thread,
          async tick() {
            const open = openThread();
            if (open === undefined) return undefined;
            return { threads: [await thread(open, THREAD_POLL_LIMIT, undefined)] };
          },
        },
      ];
    },
  };
}
