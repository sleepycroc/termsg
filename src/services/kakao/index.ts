import type { ServiceDefinition, VerifiedAccount } from "../../core/adapter.ts";
import { createAxSystem } from "../../platform/macos/ax.ts";
import { createKakaoAdapter } from "./adapter.ts";
import { KakaoSession, type KakaoDeps } from "./session.ts";
import { windowTitle } from "./tree.ts";

const NOTICE =
  "termsg reads and sends KakaoTalk messages by driving the official KakaoTalk for Mac app " +
  "through macOS Accessibility. This is unofficial automation: Kakao decides how it treats it. " +
  "Keep the volume low, and never resend a message reported as uncertain.";

export function liveDeps(stateDir: string): KakaoDeps {
  return {
    system: createAxSystem(),
    stateDir,
    now: () => new Date(),
    sleep: (ms) => Bun.sleep(ms),
    every(ms, tick) {
      const timer = setInterval(() => void tick(), ms);
      return () => clearInterval(timer);
    },
  };
}

/** Accessibility trusted, KakaoTalk running, signed in (its chat list is found). */
export async function verifyKakao(deps: KakaoDeps): Promise<VerifiedAccount> {
  const session = new KakaoSession(deps);
  const kakao = await session.connect();
  const title = windowTitle((await session.chatList(kakao.app)).node);
  return { account: title === "" ? "KakaoTalk" : title };
}

export const kakaoService: ServiceDefinition = {
  id: "kakao",
  credentials: [],
  notice: () => NOTICE,
  create: (ctx) => createKakaoAdapter(liveDeps(ctx.stateDir)),
  verify: (ctx) => verifyKakao(liveDeps(ctx.stateDir)),
};
