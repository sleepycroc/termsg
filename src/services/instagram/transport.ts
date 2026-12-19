import type { AdapterContext } from "../../core/adapter.ts";
import type { ChatId } from "../../core/types.ts";
import { igClient, sessionCell, type Fetch, type SessionCell } from "./api.ts";
import type { PollSchedule } from "./poller.ts";
import { igSession } from "./profile.ts";
import { restTransport } from "./rest-transport.ts";
import { graphqlClient, type GraphqlClient } from "./web/graphql.ts";
import { pageHolder, type PageHolder } from "./web/page.ts";
import { WEB_ENDPOINTS, type WebEndpoints } from "./web/protocol.ts";
import { webTransport } from "./web/transport.ts";
import type { IgItem, IgThread, IgUser } from "./wire.ts";
import { credentialWriter } from "./writer.ts";

export interface Snapshot {
  readonly viewer?: IgUser;
  readonly threads: readonly IgThread[];
}

export interface TransportPoll {
  readonly schedule: PollSchedule;
  /** `undefined` when there was nothing to read. */
  tick(): Promise<Snapshot | undefined>;
}

/**
 * The calls behind the adapter's one surface: Direct v2 REST on the mobile host for a manual-entry
 * session, web GraphQL for a browser login's session.
 */
export interface IgTransport {
  listThreads(): Promise<Snapshot>;
  /** The inbox's first page, read again to place a realtime message of an unknown thread. */
  refresh(): Promise<Snapshot>;
  /** The newest page of a thread, or the page older than `cursor`. */
  thread(id: ChatId, limit: number, cursor: string | undefined): Promise<IgThread>;
  send(id: ChatId, text: string): Promise<IgItem>;
  polls(openThread: () => ChatId | undefined): readonly TransportPoll[];
}

export interface TransportOptions {
  readonly fetch: Fetch;
  readonly inbox: PollSchedule;
  readonly thread: PollSchedule;
  readonly web: WebEndpoints | undefined;
}

export interface OpenedTransport {
  /** The session every request shares, with the cookies the answers set. */
  readonly cell: SessionCell;
  readonly transport: IgTransport;
  /** The page config and GraphQL client the realtime socket shares with the web transport. */
  readonly pages: PageHolder;
  readonly graphql: GraphqlClient;
}

/**
 * The session's transport. `pageAttempts` is how often a page without the viewer is loaded before
 * the session counts as logged out: once while verifying, twice for a live adapter.
 */
export function openTransport(
  ctx: AdapterContext,
  options: TransportOptions,
  pageAttempts: number,
  report?: (error: Error) => void,
): OpenedTransport {
  const session = igSession(ctx.credentials);
  const save = credentialWriter((update) => ctx.saveCredentials(update), report);
  const cell = sessionCell(session, save);
  const web = options.web ?? WEB_ENDPOINTS;
  const pages = pageHolder(web.page, cell, options.fetch, pageAttempts);
  const graphql = graphqlClient({ url: web.graphql, cell, pages, fetch: options.fetch });
  const transport =
    session.profile === "web"
      ? webTransport({ session, graphql, pages, inbox: options.inbox })
      : restTransport({
          session,
          client: igClient(cell, options.fetch),
          stateDir: ctx.stateDir,
          schedules: options,
        });
  return { cell, transport, pages, graphql };
}
