import type { AdapterContext } from "../../core/adapter.ts";
import type { ChatId } from "../../core/types.ts";
import { igClient, sessionCell, type Fetch, type SessionCell } from "./api.ts";
import { webClient, type WebFetch } from "./chrome/net.ts";
import type { PollSchedule } from "./poller.ts";
import { igSession } from "./profile.ts";
import { storedPage } from "./realtime/page-config.ts";
import { bunSocket, type SocketFactory } from "./realtime/socket.ts";
import { restTransport } from "./rest-transport.ts";
import { graphqlClient, type GraphqlClient } from "./web/graphql.ts";
import { pageHolder, type PageHolder } from "./web/page.ts";
import { usesDefaultValues } from "./web/browser-headers.ts";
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

/** What a web session stored before #97 logs once: its requests carry Chrome's default values. */
export const HEADER_VALUES_TEXT =
  "인스타 연결을 새로 하면 브라우저와 같은 헤더를 보내요. /연결 인스타 를 다시 해 주세요";

export interface TransportOptions {
  readonly restFetch: Fetch;
  readonly webFetch: WebFetch;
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
  /** The realtime socket, over the same network as the session's web requests. */
  readonly socket: SocketFactory;
}

/**
 * The session's transport. Every credential it changes (cookies, the page config) goes through one
 * writer, so the latest state is what stays saved.
 */
export function openTransport(
  ctx: AdapterContext,
  options: TransportOptions,
  report?: (error: Error) => void,
): OpenedTransport {
  const session = igSession(ctx.credentials);
  if (session.profile === "web" && usesDefaultValues(session)) ctx.log(HEADER_VALUES_TEXT);
  const save = credentialWriter((update) => ctx.saveCredentials(update), report);
  const cell = sessionCell(session, save);
  const web = options.web ?? WEB_ENDPOINTS;
  // Only a browser login's session goes through the web client; a mobile one never opens it.
  const client =
    session.profile === "web"
      ? webClient(options.webFetch, ctx.network, session.userAgent)
      : { fetch: options.restFetch, transport: "rest", socket: bunSocket };
  const pages = pageHolder({
    url: web.page,
    cell,
    fetch: client.fetch,
    stored: storedPage(ctx.credentials["pageConfig"], session.dsUserId),
    persist: (page) => save({ pageConfig: JSON.stringify(page) }),
    now: Date.now,
    randomId: () => crypto.randomUUID(),
  });
  const graphql = graphqlClient({
    url: web.graphql,
    cell,
    pages,
    fetch: client.fetch,
    transport: client.transport,
  });
  const transport =
    session.profile === "web"
      ? webTransport({ session, graphql, pages, inbox: options.inbox })
      : restTransport({
          session,
          client: igClient(cell, options.restFetch),
          stateDir: ctx.stateDir,
          schedules: options,
        });
  return { cell, transport, pages, graphql, socket: client.socket };
}
