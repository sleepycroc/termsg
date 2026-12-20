import type { Cookie } from "../../auth/cookie-login.ts";
import { AdapterError } from "../../core/errors.ts";
import type { Fetch } from "./api.ts";
import { isLoggedInUrl } from "./login-page.ts";
import { documentHeaders, type ClientHints, type HeaderValues } from "./web/browser-headers.ts";
import { jarOf } from "./web/cookie-jar.ts";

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
  /**
   * The live browser's UA and client hints, and the header values its current page's navigation
   * sent, all sent as they are.
   */
  readonly userAgent: string;
  readonly hints: ClientHints;
  readonly values: HeaderValues | undefined;
  readonly fetch: Fetch;
  readonly signal: AbortSignal;
}

/**
 * Opens the inbox page as the browser would navigate to it, with the domain's cookies and the
 * browser's UA and hints, without following redirects: Instagram answers a usable session with the
 * page and anything else with a redirect. An `AdapterError` of the transport keeps its own text.
 */
export async function checkInbox(request: InboxRequest): Promise<InboxCheck> {
  const inbox = new URL(INBOX_PATH, request.loginUrl);
  const source = {
    jar: jarOf(request.cookies, request.domain),
    userAgent: request.userAgent,
    hints: request.hints,
    values: request.values,
  };
  const response = await request
    .fetch(
      new Request(inbox.href, {
        headers: documentHeaders(source),
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]),
      }),
    )
    .catch((error: unknown) => {
      if (error instanceof AdapterError) throw error;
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
