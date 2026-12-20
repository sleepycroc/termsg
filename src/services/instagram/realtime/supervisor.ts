import { AdapterError } from "../../../core/errors.ts";
import type { PollTiming } from "../poller.ts";
import type { SessionCell } from "../api.ts";
import { cookieHeader } from "../profile.ts";
import { acceptLanguageOf } from "../web/browser-headers.ts";
import type { GraphqlClient } from "../web/graphql.ts";
import type { PageHolder } from "../web/page.ts";
import { WEB_ENDPOINTS, type WebEndpoints } from "../web/protocol.ts";
import { GATEWAY_URL, runSession, type SessionEnd, type SocketIds } from "./connection.ts";
import type { LiveMessage } from "./deltas.ts";
import { fetchMailbox } from "./mailbox.ts";
import type { SocketFactory } from "./socket.ts";

export const RELOGIN_NOTICE = "인스타가 다시 로그인하래요. /연결 인스타 를 다시 해 주세요";
const FIRST_BACKOFF_MS = 1_000;
const FAILURES_BEFORE_POLLING = 3;
const RETRY_WHILE_POLLING_MS = 5 * 60_000;

/** Where the realtime socket and its two web requests go; tests point them at 127.0.0.1. */
export interface RealtimeEndpoints extends WebEndpoints {
  readonly gateway: string;
}

export const INSTAGRAM_REALTIME: RealtimeEndpoints = { gateway: GATEWAY_URL, ...WEB_ENDPOINTS };

export interface RealtimeHooks {
  /** The socket delivers updates now; polling must stop. */
  live(): void;
  messages(messages: readonly LiveMessage[]): void;
  /** The socket failed three times in a row, or cannot connect at all; polling must start. */
  fallback(): void;
  /** Instagram logged the session out; nothing should retry. */
  deauth(): void;
}

/** `polling`: the socket can never connect for this session, so only polling is left. */
type Attempt =
  | (SessionEnd & { readonly wasLive: boolean })
  | { readonly kind: "polling"; readonly reason: string; readonly wasLive: false };

/** The page config and GraphQL client are the adapter's, shared with its web calls. */
interface Deps {
  readonly cell: SessionCell;
  readonly pages: PageHolder;
  readonly graphql: GraphqlClient;
  readonly timing: PollTiming;
  readonly hooks: RealtimeHooks;
  /** The session's socket: the Chrome helper's for a web session with the switch on. */
  readonly socket: SocketFactory;
}

/**
 * The mailbox position the next connect subscribes from (`undefined` until asked or after a
 * resnapshot), and the viewer's fbid the mailbox's first thread named.
 */
interface Cursor {
  seq: { readonly id: bigint; readonly atMs: number } | undefined;
  viewerFbid: string | undefined;
}

async function attempt(
  gateway: string,
  state: { readonly cursor: Cursor; readonly retries: number },
  deps: Deps,
  signal: AbortSignal,
): Promise<Attempt> {
  const { cursor } = state;
  let page: SocketIds;
  try {
    const { appId, viewerFbid, deviceId } = await deps.pages.current();
    if (appId === undefined) {
      return {
        kind: "dropped",
        reason: "the Instagram inbox page lacks DGWWebConfig.appId",
        wasLive: false,
      };
    }
    if (cursor.seq === undefined) {
      const mailbox = await fetchMailbox(deps.graphql);
      cursor.seq = { id: mailbox.seqId, atMs: Date.now() };
      cursor.viewerFbid ??= mailbox.viewerFbid;
    }
    const fbid = viewerFbid ?? cursor.viewerFbid;
    if (fbid === undefined) {
      return {
        kind: "polling",
        reason: "neither the page nor the inbox names the viewer's fbid",
        wasLive: false,
      };
    }
    page = { appId, viewerFbid: fbid, deviceId };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const deauth = error instanceof AdapterError && error.kind === "auth";
    return { kind: deauth ? "deauth" : "dropped", reason, wasLive: false };
  }
  if (cursor.seq === undefined) {
    return { kind: "dropped", reason: "no mailbox sequence id", wasLive: false };
  }
  let wasLive = false;
  const setup = {
    url: gateway,
    cookie: cookieHeader(deps.cell.get()),
    userAgent: deps.cell.get().userAgent,
    acceptLanguage: acceptLanguageOf(deps.cell.get()),
    page,
    seqId: cursor.seq.id,
    seqAtMs: cursor.seq.atMs,
    retries: state.retries,
  };
  const hooks = {
    live: () => {
      wasLive = true;
      deps.hooks.live();
    },
    delta: (delta: { readonly messages: readonly LiveMessage[]; readonly seqId?: bigint }) => {
      deps.hooks.messages(delta.messages);
      if (delta.seqId !== undefined && (cursor.seq === undefined || delta.seqId > cursor.seq.id)) {
        cursor.seq = { id: delta.seqId, atMs: Date.now() };
      }
    },
  };
  const io = { wait: deps.timing.wait, socket: deps.socket };
  const end = await runSession(setup, hooks, io, signal);
  if (end.kind === "resnapshot") cursor.seq = undefined;
  return { ...end, wasLive };
}

/**
 * Keeps the realtime socket connected until `signal` aborts: it reconnects after 1 s, then 2 s;
 * after three failures in a row it asks for polling and retries every 5 minutes. Every connect uses
 * the held page config; a reconnect never loads the page. Without the viewer's fbid it asks for
 * polling and stops.
 */
export async function runRealtime(gateway: string, deps: Deps, signal: AbortSignal): Promise<void> {
  const cursor: Cursor = { seq: undefined, viewerFbid: undefined };
  let failures = 0;
  while (!signal.aborted) {
    const end = await attempt(gateway, { cursor, retries: failures }, deps, signal);
    if (signal.aborted) return;
    if (end.kind === "deauth") {
      deps.hooks.deauth();
      return;
    }
    if (end.kind === "polling") {
      deps.hooks.fallback();
      return;
    }
    failures = end.wasLive ? 1 : failures + 1;
    if (failures === FAILURES_BEFORE_POLLING) deps.hooks.fallback();
    const delay =
      failures >= FAILURES_BEFORE_POLLING
        ? RETRY_WHILE_POLLING_MS
        : FIRST_BACKOFF_MS * 2 ** (failures - 1);
    await deps.timing.wait(delay, signal);
  }
}
