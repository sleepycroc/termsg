import { AdapterError } from "../../../core/errors.ts";
import type { PollTiming } from "../poller.ts";
import type { SessionCell } from "../api.ts";
import { cookieHeader } from "../profile.ts";
import type { GraphqlClient } from "../web/graphql.ts";
import type { PageHolder } from "../web/page.ts";
import { WEB_ENDPOINTS, type WebEndpoints } from "../web/protocol.ts";
import { GATEWAY_URL, runSession, type SessionEnd, type SocketIds } from "./connection.ts";
import type { LiveMessage } from "./deltas.ts";
import { fetchSeqId } from "./mailbox.ts";
import type { PageConfig } from "./page-config.ts";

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
  /** The socket failed three times in a row; polling must start. */
  fallback(): void;
  /** Instagram logged the session out; nothing should retry. */
  deauth(): void;
}

/** The socket's ids from the page, or the names of the entries the page lacks. */
function socketIds(page: PageConfig): SocketIds | string {
  const { appId, viewerFbid, deviceId } = page;
  if (appId !== undefined && viewerFbid !== undefined) return { appId, viewerFbid, deviceId };
  const missing = [
    ...(appId === undefined ? ["DGWWebConfig.appId"] : []),
    ...(viewerFbid === undefined ? ["PolarisViewer.data.fbid"] : []),
  ];
  return `the Instagram inbox page lacks ${missing.join(", ")}`;
}

type Attempt = SessionEnd & { readonly wasLive: boolean };

/** The page config and GraphQL client are the adapter's, shared with its web calls. */
interface Deps {
  readonly cell: SessionCell;
  readonly pages: PageHolder;
  readonly graphql: GraphqlClient;
  readonly timing: PollTiming;
  readonly hooks: RealtimeHooks;
}

/** The mailbox position the next connect subscribes from; `undefined` until asked or after a resnapshot. */
interface Cursor {
  seq: { readonly id: bigint; readonly atMs: number } | undefined;
}

async function attempt(
  gateway: string,
  state: { readonly cursor: Cursor; readonly retries: number; readonly reconnect: boolean },
  deps: Deps,
  signal: AbortSignal,
): Promise<Attempt> {
  const { cursor } = state;
  let page: SocketIds | string;
  try {
    page = socketIds(await (state.reconnect ? deps.pages.reload() : deps.pages.current()));
    if (typeof page !== "string") {
      cursor.seq ??= { id: await fetchSeqId(deps.graphql), atMs: Date.now() };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const deauth = error instanceof AdapterError && error.kind === "auth";
    return { kind: deauth ? "deauth" : "dropped", reason, wasLive: false };
  }
  if (typeof page === "string") return { kind: "dropped", reason: page, wasLive: false };
  if (cursor.seq === undefined) {
    return { kind: "dropped", reason: "no mailbox sequence id", wasLive: false };
  }
  let wasLive = false;
  const setup = {
    url: gateway,
    cookie: cookieHeader(deps.cell.get()),
    userAgent: deps.cell.get().userAgent,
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
  const end = await runSession(setup, hooks, deps.timing, signal);
  if (end.kind === "resnapshot") cursor.seq = undefined;
  return { ...end, wasLive };
}

/**
 * Keeps the realtime socket connected until `signal` aborts: it reconnects after 1 s, then 2 s;
 * after three failures in a row it asks for polling and retries every 5 minutes. Every reconnect
 * reloads the inbox page.
 */
export async function runRealtime(gateway: string, deps: Deps, signal: AbortSignal): Promise<void> {
  const cursor: Cursor = { seq: undefined };
  let failures = 0;
  let reconnect = false;
  while (!signal.aborted) {
    const state = { cursor, retries: failures, reconnect };
    reconnect = true;
    const end = await attempt(gateway, state, deps, signal);
    if (signal.aborted) return;
    if (end.kind === "deauth") {
      deps.hooks.deauth();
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
