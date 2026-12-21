import { AdapterError } from "../../../core/errors.ts";
import { SUSPENDED_TEXT } from "../login-check.ts";
import { clearsCookie } from "./cookie-jar.ts";
import { fingerprintText, type Fingerprint } from "./fingerprint.ts";

export const LOGIN_REDIRECT_TEXT =
  "인스타가 로그인 화면으로 보냈어요 (로그인 만료). /연결 인스타 를 다시 해 주세요";
export const CLEARED_SESSION_TEXT = "인스타가 세션 쿠키를 지웠어요. /연결 인스타 를 다시 해 주세요";
export const VERIFY_CHALLENGE_TEXT = "인스타가 본인 확인을 원해요. /연결 인스타 를 다시 해 주세요";
export const CONSENT_TEXT =
  "인스타가 동의 화면을 띄웠어요. 브라우저로 인스타에 들어가 동의한 뒤 /연결 인스타 를 다시 해 주세요";
export const NO_TOKENS_TEXT = "인스타 페이지에서 토큰을 찾지 못했어요";
export const GRAPHQL_LOGIN_TEXT =
  "인스타 GraphQL 이 로그인이 필요하다고 했어요. /연결 인스타 를 다시 해 주세요";
export const TOO_MANY_HOPS_TEXT = "인스타가 주소를 5번 넘게 옮겼어요";
export const PAGE_ACTOR_TEXT =
  "인스타 연결 정보를 새로 받아야 해요. /연결 인스타 를 다시 해 주세요";

/**
 * A page whose tokens cannot be proven the session's (`provenPage`), on a login or a first load,
 * with why (`actorText`) and the page's fingerprint, neither holding an id or a secret.
 */
export const unprovenPage = (actor: string, print: Fingerprint): AdapterError =>
  new AdapterError("auth", `${PAGE_ACTOR_TEXT} [${actor}] ${fingerprintText(print)}`);

export const otherHost = (host: string): AdapterError =>
  new AdapterError("unavailable", `인스타가 다른 주소(${host})로 보냈어요`);

export const noTokens = (print: Fingerprint): AdapterError =>
  new AdapterError("unavailable", `${NO_TOKENS_TEXT} ${fingerprintText(print)}`);

/** Where an Instagram redirect sends a session that is not simply moving on. */
export type Verdict = "challenge" | "checkpoint" | "suspended" | "consent" | "login";

/**
 * The verdict of a redirect to `path`, checked in mautrix's order (challenge, suspended, consent,
 * checkpoint, login: `pkg/messagix/httpclient/http.go:466-473,512-529`). `/accounts/login/` and
 * `/accounts/disabled/` are termsg's own, kept from the login check.
 */
export function verdictOf(path: string): Verdict | undefined {
  const at = `/${path.replace(/^\/+|\/+$/g, "")}/`;
  if (
    at.includes("/challenge/") ||
    at.includes("/auth_platform/") ||
    at === "/accounts/scraping_warning/" ||
    at === "/accounts/update_risky_contactpoint/"
  ) {
    return "challenge";
  }
  if (at === "/accounts/suspended/" || at === "/accounts/disabled/") return "suspended";
  if (at === "/consent/" || at === "/terms/unblock/" || at.startsWith("/privacy/consent/")) {
    return "consent";
  }
  if (at.includes("/checkpoint/")) return "checkpoint";
  if (at.startsWith("/accounts/login/") || at === "/login.php/") return "login";
  return undefined;
}

const VERDICT_TEXTS: Readonly<Record<Verdict, string>> = {
  challenge: VERIFY_CHALLENGE_TEXT,
  checkpoint: VERIFY_CHALLENGE_TEXT,
  suspended: SUSPENDED_TEXT,
  consent: CONSENT_TEXT,
  login: LOGIN_REDIRECT_TEXT,
};

/** The error a verdict means for a running session (verify, polling, GraphQL). */
export const verdictError = (verdict: Verdict): AdapterError =>
  new AdapterError("auth", VERDICT_TEXTS[verdict]);

/** Whether a redirect may be followed there with the session's cookies: https on instagram.com. */
export const isInstagram = (url: URL): boolean =>
  url.protocol === "https:" &&
  (url.hostname === "instagram.com" || url.hostname.endsWith(".instagram.com"));

/** The `auth` error a response means by itself: a cleared `sessionid`, or HTTP 401. */
export function sessionEnded(response: Response, now: number): AdapterError | undefined {
  if (clearsCookie(response, "sessionid", now)) {
    return new AdapterError("auth", CLEARED_SESSION_TEXT);
  }
  return response.status === 401 ? new AdapterError("auth", LOGIN_REDIRECT_TEXT) : undefined;
}
