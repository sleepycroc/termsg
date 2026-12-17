import { cookiesNamed, type Cookie } from "../../auth/cookie-login.ts";
import { AdapterError } from "../../core/errors.ts";
import type { Fetch } from "./api.ts";
import { isLoggedInUrl } from "./login-page.ts";

export const CHALLENGE_TEXT = "인스타가 본인 확인을 원해요. 창을 다시 열게요";
export const SUSPENDED_TEXT = "계정이 제한됐어요.";
export const RATE_LIMITED_TEXT = "잠시 후 다시 해 주세요.";

const INBOX_PATH = "/direct/inbox/";
const CHECK_TIMEOUT_MS = 20_000;

export type InboxCheck =
  | { readonly kind: "ok" }
  | { readonly kind: "challenge"; readonly url: string };

export interface InboxRequest {
  readonly loginUrl: string;
  readonly domain: string;
  readonly cookies: readonly Cookie[];
  readonly userAgent: string;
  readonly fetch: Fetch;
  readonly signal: AbortSignal;
}

function cookieHeader(cookies: readonly Cookie[], domain: string): string {
  const names = [...new Set(cookies.map((cookie) => cookie.name))];
  return names
    .flatMap((name) => {
      const value = cookiesNamed(cookies, domain, [name])?.[name];
      return value === undefined ? [] : [`${name}=${value}`];
    })
    .join("; ");
}

/**
 * Opens the inbox page with the session's cookies and the browser's UA, without following
 * redirects: Instagram answers a usable session with the page and anything else with a redirect.
 */
export async function checkInbox(request: InboxRequest): Promise<InboxCheck> {
  const inbox = new URL(INBOX_PATH, request.loginUrl);
  const response = await request
    .fetch(
      new Request(inbox.href, {
        headers: {
          "User-Agent": request.userAgent,
          Cookie: cookieHeader(request.cookies, request.domain),
        },
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
      }),
    )
    .catch((error: unknown) => {
      throw new AdapterError("network", "인스타 받은 편지함을 열지 못했어요", { cause: error });
    });
  await response.body?.cancel();
  if (response.status === 429) throw new AdapterError("rate_limited", RATE_LIMITED_TEXT);
  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400 && location !== null) {
    const target = new URL(location, inbox);
    if (/^\/(challenge|checkpoint)\//.test(target.pathname)) {
      return { kind: "challenge", url: target.href };
    }
    if (/^\/accounts\/(suspended|disabled)\//.test(target.pathname)) {
      throw new AdapterError("auth", SUSPENDED_TEXT);
    }
    if (isLoggedInUrl(target.href, request.loginUrl)) return { kind: "ok" };
    throw new AdapterError("auth", "인스타가 이 로그인을 받아 주지 않았어요. 다시 연결해 주세요");
  }
  if (response.ok) return { kind: "ok" };
  throw new AdapterError("unavailable", `인스타 받은 편지함이 HTTP ${response.status}로 답했어요`);
}
