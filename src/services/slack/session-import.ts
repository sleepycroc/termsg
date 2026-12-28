import { decryptCookieValue, readCookieBlob } from "../../auth/app-import/cookies.ts";
import {
  AppImportError,
  importAdapterError,
  KEYCHAIN_EXPLAIN,
} from "../../auth/app-import/errors.ts";
import { safeStorageKey } from "../../auth/app-import/keychain.ts";
import { scanLevelDb } from "../../auth/app-import/leveldb.ts";
import { slackStores, type AppStore } from "../../auth/app-import/stores.ts";
import { systemImport, type ImportSystem } from "../../auth/app-import/system.ts";
import type { Credentials, LoginContext } from "../../core/adapter.ts";
import type { SlackOptions } from "./config.ts";

/** A Slack web session token (`xoxc-`), as stored by the signed-in web client. */
const SLACK_TOKEN = /xoxc-\d+-\d+-\d+-[0-9a-f]{64}/gi;

/** The login methods suggested when an import cannot produce a session. */
const FALLBACK_METHODS = "이메일 코드·브라우저·공식 앱(OAuth)·직접 입력";

export { KEYCHAIN_EXPLAIN };

export interface SlackSessionCandidate {
  readonly sessionToken: string;
  readonly teamDomain?: string;
  readonly teamName?: string;
}

/** The domain and name recorded just before a token in a Slack `localConfig` record. */
export function teamContextFor(
  text: string,
  token: string,
): Pick<SlackSessionCandidate, "teamDomain" | "teamName"> {
  const at = text.indexOf(token);
  if (at < 0) return {};
  const before = text.slice(Math.max(0, at - 1200), at);
  const domain = [...before.matchAll(/"domain":"([^"]+)"/g)].at(-1)?.[1];
  const name = [...before.matchAll(/"name":"([^"]+)"/g)].at(-1)?.[1];
  return {
    ...(domain === undefined ? {} : { teamDomain: domain }),
    ...(name === undefined ? {} : { teamName: name }),
  };
}

/** The first signed-in store that holds Slack session tokens, with a candidate per workspace. */
export function slackSessionStore(
  sys: ImportSystem,
): { readonly store: AppStore; readonly candidates: readonly SlackSessionCandidate[] } | undefined {
  for (const store of slackStores(sys)) {
    const { text, matches } = scanLevelDb(sys, store.leveldbDirs, SLACK_TOKEN);
    if (matches.length === 0) continue;
    const candidates = matches.map((token) => ({
      sessionToken: token,
      ...teamContextFor(text, token),
    }));
    return { store, candidates };
  }
  return undefined;
}

/** The `d` cookie of `slack.com` from a store, decrypted with its Safe Storage key. */
export function readSlackDCookie(
  sys: ImportSystem,
  store: AppStore,
  key: Buffer,
): string | undefined {
  if (store.cookiesDbPath === undefined) return undefined;
  const blob = readCookieBlob(sys.readFile(store.cookiesDbPath), "slack.com", "d");
  return blob === undefined ? undefined : decryptCookieValue(blob, key);
}

function labelOf(candidate: SlackSessionCandidate, index: number): string {
  const { teamName, teamDomain } = candidate;
  if (teamName !== undefined && teamDomain !== undefined && teamName !== teamDomain) {
    return `${teamName} (${teamDomain})`;
  }
  return teamDomain ?? teamName ?? `워크스페이스 ${index + 1}`;
}

async function pickWorkspace(
  ctx: LoginContext,
  candidates: readonly SlackSessionCandidate[],
): Promise<SlackSessionCandidate> {
  const [first, ...rest] = candidates;
  if (first === undefined) throw new AppImportError("no-login", "no workspace");
  if (rest.length === 0) return first;
  const [id] = await ctx.choose({
    label: "워크스페이스",
    options: candidates.map((candidate, index) => ({
      id: String(index),
      label: labelOf(candidate, index),
    })),
  });
  return candidates[Number(id)] ?? first;
}

/**
 * Imports a Slack web session (token `xoxc-` plus the `d` cookie) from the signed-in Slack
 * desktop app or a Chromium browser on this Mac, picking the workspace when several are found.
 * Nothing is written to the app or the profile, and no request is made; connect's `auth.test`
 * does the one check. The stored values and realtime are identical to the other session logins.
 */
export function slackSessionImport(options: SlackOptions) {
  return async (ctx: LoginContext): Promise<Credentials> => {
    const sys = options.importSystem ?? systemImport();
    if (sys.platform !== "darwin") {
      throw importAdapterError(
        new AppImportError("unsupported", "not macOS"),
        "슬랙",
        FALLBACK_METHODS,
      );
    }
    const found = slackSessionStore(sys);
    if (found === undefined) {
      throw importAdapterError(
        new AppImportError("no-login", "no token"),
        "슬랙",
        FALLBACK_METHODS,
      );
    }
    try {
      ctx.show({ kind: "text", text: `${found.store.label}에서 로그인을 가져오는 중이에요` });
      const key = safeStorageKey(sys, found.store.keychainService);
      const d = readSlackDCookie(sys, found.store, key);
      if (d === undefined || d === "") {
        throw new AppImportError("no-login", "no d cookie");
      }
      const picked = await pickWorkspace(ctx, found.candidates);
      return {
        sessionToken: picked.sessionToken,
        sessionCookie: d,
        userAgent: ctx.userAgent,
        ...(picked.teamDomain === undefined ? {} : { teamDomain: picked.teamDomain }),
      };
    } catch (error) {
      if (error instanceof AppImportError)
        throw importAdapterError(error, "슬랙", FALLBACK_METHODS);
      throw error;
    }
  };
}
