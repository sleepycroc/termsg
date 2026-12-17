import type { LoginContext, LoginMethod } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { RemoteAuthKeys } from "./remote-auth-keys.ts";
import {
  DISCORD_ORIGIN,
  realRemoteAuthTimers,
  runRemoteAuth,
  type RemoteAuthTimers,
} from "./remote-auth.ts";

/** Where the QR login talks to Discord; tests point both URLs at 127.0.0.1. */
export interface RemoteAuthEndpoints {
  readonly gatewayUrl: string;
  readonly loginUrl: string;
  readonly timers: RemoteAuthTimers;
}

export const REMOTE_AUTH_ENDPOINTS: RemoteAuthEndpoints = {
  gatewayUrl: "wss://remote-auth-gateway.discord.gg/?v=2",
  loginUrl: "https://discord.com/api/v9/users/@me/remote-auth/login",
  timers: realRemoteAuthTimers,
};

export const QR_NOTICE =
  "디스코드는 사용자 계정 자동화(셀프봇)를 약관으로 금지해요. 계정이 정지될 수 있어요. 계속할까요?";
export const QR_CAPTION = "폰의 디스코드 앱에서 QR 코드 스캔으로 찍어 주세요";
export const QR_EXPIRED = "QR 시간이 지났어요. 다시 시도해 주세요.";
export const CAPTCHA_REQUIRED = "디스코드가 캡차를 요구해요. 직접 입력으로 토큰을 넣어 주세요.";
/** New QRs after the first one times out (close code 4003). */
export const MAX_REGENERATIONS = 3;

export const confirmOnPhone = (username: string) => `폰에서 @${username} 로그인을 확인해 주세요`;

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null ? Reflect.get(body, key) : undefined;
}

async function readBody(response: Response): Promise<unknown> {
  try {
    const parsed: unknown = await response.json();
    return parsed;
  } catch {
    return undefined;
  }
}

/** Trades the ticket of `pending_login` for the user token, decrypted with the session's key. */
async function exchangeTicket(
  loginUrl: string,
  ticket: string,
  keys: RemoteAuthKeys,
  ctx: LoginContext,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(loginUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: DISCORD_ORIGIN,
        "User-Agent": ctx.userAgent,
      },
      body: JSON.stringify({ ticket }),
      signal: ctx.signal,
    });
  } catch (error) {
    ctx.signal.throwIfAborted();
    throw new AdapterError("network", "디스코드에 연결하지 못했어요", { cause: error });
  }
  const body = await readBody(response);
  if (response.status === 400 && field(body, "captcha_key") !== undefined) {
    throw new AdapterError("auth", CAPTCHA_REQUIRED);
  }
  const encrypted = field(body, "encrypted_token");
  if (!response.ok || typeof encrypted !== "string") {
    throw new AdapterError(
      response.status === 401 ? "auth" : "unavailable",
      `디스코드가 QR 로그인을 받아 주지 않았어요 (${response.status})`,
    );
  }
  return new TextDecoder().decode(await keys.decrypt(encrypted));
}

/**
 * `QR`: shows a remote-auth QR the Discord phone app scans and confirms, then stores the user
 * token it hands over. A QR that times out is replaced up to `MAX_REGENERATIONS` times.
 */
export function discordQrLogin(endpoints: RemoteAuthEndpoints): LoginMethod {
  return {
    id: "qr",
    label: "QR",
    fills: ["token", "tokenType"],
    skips: [],
    provider: () => undefined,
    available: () => true,
    notice: () => QR_NOTICE,
    async run(ctx) {
      for (let regenerated = 0; ; regenerated += 1) {
        const end = await runRemoteAuth({
          gatewayUrl: endpoints.gatewayUrl,
          userAgent: ctx.userAgent,
          timers: endpoints.timers,
          signal: ctx.signal,
          onQr: (data, expiresAt) => ctx.show({ kind: "qr", data, caption: QR_CAPTION, expiresAt }),
          onScanned: (username) => ctx.show({ kind: "text", text: confirmOnPhone(username) }),
        });
        if (end.kind === "ticket") {
          const token = await exchangeTicket(endpoints.loginUrl, end.ticket, end.keys, ctx);
          return { token, tokenType: "user" };
        }
        if (regenerated >= MAX_REGENERATIONS) throw new AdapterError("unavailable", QR_EXPIRED);
      }
    },
  };
}
