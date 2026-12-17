import { AdapterError } from "../core/errors.ts";

/**
 * An OAuth 2.0 authorization-code login for a native app (RFC 8252): a one-shot HTTP server on a
 * loopback redirect receives the code, protected by PKCE S256 (RFC 7636) and a random `state`.
 */
export interface LoopbackOptions {
  readonly authorizeUrl: string;
  readonly tokenUrl: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  /** Extra authorize parameters such as `scope` or `user_scope`. */
  readonly params: Readonly<Record<string, string>>;
  /** `port: 0` lets the system pick a free port; a fixed port must be free. */
  readonly redirect: {
    readonly host: "localhost" | "127.0.0.1";
    readonly port: number;
    readonly path: string;
  };
  readonly signal: AbortSignal;
  /** Told the authorize URL once the server listens, before the browser opens. */
  waiting(url: string): void;
  openUrl(url: string): Promise<void>;
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
  readonly timeoutMs?: number;
}

export const DEFAULT_LOGIN_TIMEOUT_MS = 300_000;
export const SUCCESS_TEXT = "로그인됐어요. 터미널로 돌아가세요.";
const FAILURE_TEXT = "로그인하지 못했어요. 터미널을 확인하세요.";
/** At least 32 random bytes for the verifier and the state (RFC 7636 §7.1). */
const RANDOM_BYTES = 32;

const base64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(RANDOM_BYTES)));
}

/** `BASE64URL(SHA256(ASCII(verifier)))`, the S256 code challenge. */
export async function codeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

const page = (text: string, status: number) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>termsg</title><p>${text}</p>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", connection: "close" },
  });

function listen(options: LoopbackOptions, handle: (request: Request) => Response) {
  const { host, port } = options.redirect;
  try {
    return Bun.serve({ hostname: host, port, fetch: handle });
  } catch (error) {
    if (port !== 0 && error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
      throw new AdapterError("unavailable", `${port} 포트를 쓰는 중이에요`, { cause: error });
    }
    throw error;
  }
}

/** The code from the first callback with the right `state`, or the error it reported. */
function callbackResult(url: URL, state: string): { code: string } | AdapterError {
  const error = url.searchParams.get("error");
  if (url.searchParams.get("state") !== state) {
    return new AdapterError("auth", "로그인 응답의 state 가 맞지 않아요");
  }
  if (error === "access_denied") return new AdapterError("auth", "로그인을 취소했어요");
  if (error !== null) return new AdapterError("auth", `로그인하지 못했어요: ${error}`);
  const code = url.searchParams.get("code");
  return code === null || code === ""
    ? new AdapterError("auth", "로그인 응답에 code 가 없어요")
    : { code };
}

async function exchange(
  options: LoopbackOptions,
  code: string,
  verifier: string,
  redirectUri: string,
): Promise<Readonly<Record<string, unknown>>> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    client_id: options.clientId,
    redirect_uri: redirectUri,
  });
  if (options.clientSecret !== undefined) body.set("client_secret", options.clientSecret);
  let response: Response;
  try {
    response = await options.fetch(options.tokenUrl, {
      method: "POST",
      headers: { accept: "application/json" },
      body,
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted) throw options.signal.reason;
    throw new AdapterError("network", "토큰을 받는 서버에 닿지 못했어요", { cause: error });
  }
  // The body may carry tokens or the code, so neither error quotes it.
  if (!response.ok)
    throw new AdapterError("auth", `토큰을 받지 못했어요 (HTTP ${response.status})`);
  const parsed: unknown = await response.json().catch(() => undefined);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new AdapterError("auth", "토큰 응답을 읽지 못했어요");
  }
  return Object.fromEntries(Object.entries(parsed));
}

/**
 * Opens the authorize URL, waits for the callback, and returns the token endpoint's JSON for the
 * service to interpret. The server answers only the exact callback path on the requested loopback
 * host, stops after the first callback with the right `state`, and is always closed before this
 * settles, so the port is free again. Rejects with an `AdapterError`, or the signal's reason.
 */
export async function oauthLoopback(
  options: LoopbackOptions,
): Promise<Readonly<Record<string, unknown>>> {
  const { signal } = options;
  signal.throwIfAborted();
  const verifier = randomToken();
  const state = randomToken();
  const challenge = await codeChallenge(verifier);
  const callback = Promise.withResolvers<string>();
  let settled = false;
  const server = listen(options, (request) => {
    const url = new URL(request.url);
    if (settled || url.pathname !== options.redirect.path)
      return new Response(null, { status: 404 });
    const result = callbackResult(url, state);
    settled = true;
    if (result instanceof AdapterError) {
      callback.reject(result);
      return page(FAILURE_TEXT, 400);
    }
    callback.resolve(result.code);
    return page(SUCCESS_TEXT, 200);
  });
  if (server.port === undefined) {
    await server.stop(true);
    throw new AdapterError("unavailable", "로그인 서버의 포트를 열지 못했어요");
  }
  const redirectUri = `http://${options.redirect.host}:${server.port}${options.redirect.path}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const timer = setTimeout(
    () => callback.reject(new AdapterError("auth", "로그인 시간이 지났어요")),
    timeoutMs,
  );
  const abort = () => callback.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const authorize = new URL(options.authorizeUrl);
    const query = {
      ...options.params,
      response_type: "code",
      client_id: options.clientId,
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    };
    for (const [key, value] of Object.entries(query)) authorize.searchParams.set(key, value);
    options.waiting(authorize.href);
    void options.openUrl(authorize.href);
    const code = await callback.promise;
    return await exchange(options, code, verifier, redirectUri);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    // A forced stop on abort or error; after a callback the success page is sent first.
    await server.stop(!settled);
  }
}
