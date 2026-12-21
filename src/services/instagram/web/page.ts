import { AdapterError } from "../../../core/errors.ts";
import type { Fetch, SessionCell } from "../api.ts";
import {
  actorText,
  mergePage,
  PAGE_VERSION,
  provenPage,
  type StoredPage,
} from "../realtime/page-config.ts";
import { loadDocument } from "./document-request.ts";
import { fingerprintText, type Fingerprint, type PageRead } from "./fingerprint.ts";
import { noTokens, unprovenPage } from "./verdicts.ts";

export const STALE_TEXT =
  "인스타 페이지 토큰을 새로 받지 못했어요. 잠시 후 다시 시도해요 (계속되면 /연결 인스타)";
const FIRST_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;

/**
 * The one page config an adapter's GraphQL calls and realtime socket share. `current` gives the
 * held config: the stored `pageConfig`, else the result of one first load over HTTP. Only GraphQL
 * code 1357004 calls `reload`. Concurrent loads share one request.
 */
export interface PageHolder {
  current(): Promise<StoredPage>;
  reload(): Promise<StoredPage>;
}

export interface PageDeps {
  readonly url: string;
  readonly cell: SessionCell;
  readonly fetch: Fetch;
  readonly stored: StoredPage | undefined;
  /** Saves a loaded (and merged) config as `pageConfig`. */
  persist(page: StoredPage): void;
  readonly now: () => number;
  readonly randomId: () => string;
}

/**
 * A successful load takes the new tokens and ids, keeps the held viewer fields the page lacks, and
 * is persisted. A failed load starts a backoff of 1 minute, doubling up to 15 (mautrix
 * `pkg/instameow/client.go:201-203,247-248`); meanwhile `current` keeps the held config. Errors the
 * load classifies pass through unchanged; a reload that finds no tokens, or that the backoff
 * blocks, is the stale-token error. A first load that finds no tokens is the missing-token error,
 * and one the backoff blocks repeats the first load's error. A loaded page is used only when
 * `provenPage` accepts it: an unproven reload keeps the held config (the stale-token error), and an
 * unproven first load is the `auth` error that asks for a new connect. Nothing unproven is persisted.
 */
export function pageHolder(deps: PageDeps): PageHolder {
  let held = deps.stored;
  let inFlight: Promise<StoredPage> | undefined;
  let backoffMs = 0;
  let blockedUntil = 0;
  let lastError: unknown;
  let lastPrint: Fingerprint | undefined;

  const stale = (): AdapterError => {
    const age = held === undefined ? undefined : deps.now() - held.capturedAt;
    const print =
      lastPrint === undefined
        ? `[config age ${Math.round((age ?? 0) / 60_000)} min]`
        : fingerprintText(lastPrint, age);
    return new AdapterError("unavailable", `${STALE_TEXT} ${print}`);
  };
  const fail = (error: unknown): never => {
    backoffMs = Math.min(Math.max(backoffMs * 2, FIRST_BACKOFF_MS), MAX_BACKOFF_MS);
    blockedUntil = deps.now() + backoffMs;
    lastError = error;
    throw error;
  };

  const load = async (): Promise<StoredPage> => {
    const first = held === undefined;
    if (deps.now() < blockedUntil) throw first ? lastError : stale();
    let read: PageRead;
    try {
      read = await loadDocument(deps.url, deps.cell, deps.fetch, deps.now, deps.randomId);
    } catch (error) {
      return fail(error);
    }
    lastPrint = read.fingerprint;
    if (read.config === undefined) return fail(first ? noTokens(read.fingerprint) : stale());
    const { dsUserId } = deps.cell.get();
    const proven = provenPage(read.config, dsUserId);
    if (proven === undefined) {
      return fail(
        first ? unprovenPage(actorText(read.config, dsUserId), read.fingerprint) : stale(),
      );
    }
    const page: StoredPage = {
      ...mergePage(held, proven),
      version: PAGE_VERSION,
      capturedAt: deps.now(),
    };
    held = page;
    backoffMs = 0;
    blockedUntil = 0;
    deps.persist(page);
    return page;
  };
  const shared = (): Promise<StoredPage> => {
    inFlight ??= load().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  };
  return {
    current: () => (held === undefined ? shared() : Promise.resolve(held)),
    reload: shared,
  };
}
