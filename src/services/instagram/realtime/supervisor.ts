import { AdapterError } from "../../../core/errors.ts";
import type { Fetch } from "../api.ts";
import type { PollTiming } from "../poller.ts";
import { cookieHeader, type IgSession } from "../profile.ts";
import { GATEWAY_URL, runSession, WEB_ORIGIN, type SessionEnd } from "./connection.ts";
import type { LiveMessage } from "./deltas.ts";
import { fetchSeqId } from "./mailbox.ts";
import { parsePageConfig, type PageConfig } from "./page-config.ts";

export const RELOGIN_NOTICE = "인스타가 다시 로그인하래요. /연결 인스타 를 다시 해 주세요";
const FIRST_BACKOFF_MS = 1_000;
const FAILURES_BEFORE_POLLING = 3;
const RETRY_WHILE_POLLING_MS = 5 * 60_000;

/** Where the realtime socket and its two web requests go; tests point them at 127.0.0.1. */
export interface RealtimeEndpoints {
  readonly gateway: string;
  readonly page: string;
  readonly graphql: string;
}

export const INSTAGRAM_REALTIME: RealtimeEndpoints = {
  gateway: GATEWAY_URL,
  page: `${WEB_ORIGIN}/direct/inbox/`,
  graphql: `${WEB_ORIGIN}/api/graphql`,
};

export interface RealtimeHooks {
  /** The socket delivers updates now; polling must stop. */
  live(): void;
  messages(messages: readonly LiveMessage[]): void;
  /** The socket failed three times in a row; polling must start. */
  fallback(): void;
  /** Instagram logged the session out; nothing should retry. */
  deauth(): void;
}

const isLoginRedirect = (response: Response): boolean => {
  const location = response.headers.get("location") ?? "";
  return (
    response.status >= 300 &&
    response.status < 400 &&
    /\/(accounts\/login|challenge)/.test(location)
  );
};

async function loadPage(
  endpoints: RealtimeEndpoints,
  session: IgSession,
  fetcher: Fetch,
): Promise<PageConfig> {
  const response = await fetcher(
    new Request(endpoints.page, {
      redirect: "manual",
      headers: {
        Cookie: cookieHeader(session),
        "User-Agent": session.userAgent,
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(20_000),
    }),
  );
  if (response.status === 401 || isLoginRedirect(response)) {
    throw new AdapterError("auth", RELOGIN_NOTICE);
  }
  if (!response.ok) {
    throw new AdapterError("network", `the Instagram inbox page answered HTTP ${response.status}`);
  }
  return parsePageConfig(await response.text(), () => crypto.randomUUID());
}

type Attempt = SessionEnd & { readonly wasLive: boolean };

interface Deps {
  readonly fetch: Fetch;
  readonly timing: PollTiming;
  readonly hooks: RealtimeHooks;
}

/** The mailbox position the next connect subscribes from; `undefined` until asked or after a resnapshot. */
interface Cursor {
  seq: { readonly id: bigint; readonly atMs: number } | undefined;
}

async function attempt(
  endpoints: RealtimeEndpoints,
  session: IgSession,
  state: { readonly cursor: Cursor; readonly retries: number },
  deps: Deps,
  signal: AbortSignal,
): Promise<Attempt> {
  const { cursor } = state;
  let page: PageConfig;
  try {
    page = await loadPage(endpoints, session, deps.fetch);
    cursor.seq ??= {
      id: await fetchSeqId(endpoints.graphql, session, page, deps.fetch),
      atMs: Date.now(),
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const deauth = error instanceof AdapterError && error.kind === "auth";
    return { kind: deauth ? "deauth" : "dropped", reason, wasLive: false };
  }
  let wasLive = false;
  const setup = {
    url: endpoints.gateway,
    cookie: cookieHeader(session),
    userAgent: session.userAgent,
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
 * after three failures in a row it asks for polling and retries every 5 minutes.
 */
export async function runRealtime(
  endpoints: RealtimeEndpoints,
  session: IgSession,
  deps: Deps,
  signal: AbortSignal,
): Promise<void> {
  const cursor: Cursor = { seq: undefined };
  let failures = 0;
  while (!signal.aborted) {
    const end = await attempt(endpoints, session, { cursor, retries: failures }, deps, signal);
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
