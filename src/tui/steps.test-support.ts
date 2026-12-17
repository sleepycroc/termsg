import type { Credentials, LoginContext, LoginMethod } from "../core/adapter.ts";
import { fakeDefinition, launchConnect, SECRET, waitPrompt } from "./connect.test-support.ts";
import type { manualClock } from "./clock.test-support.ts";

export const QR_DATA = "https://example.com/ra/termsg-fake-0123456789";
export const QR_CAPTION = "휴대폰 앱으로 QR을 찍으세요";
export const WORKSPACES = [
  { id: "T1", label: "Alpha" },
  { id: "T2", label: "Beta" },
  { id: "T3", label: "Gamma" },
];
/** How long the fake QR lives: `남은 시간 2:05` when shown. */
const QR_LIFETIME_MS = 125_000;

/**
 * Slack with `이메일 코드` (asks a secret code, then which workspaces) and `QR` (shows a QR and
 * waits until the test calls `finish`). Both fill the token with `SECRET`.
 */
export function stepMethods(clock: ReturnType<typeof manualClock>) {
  const codes: string[] = [];
  const chosen: (readonly string[])[] = [];
  const started = Promise.withResolvers<LoginContext>();
  const result = Promise.withResolvers<Credentials>();
  const email: LoginMethod = {
    id: "email",
    label: "이메일 코드",
    fills: ["token"],
    skips: [],
    provider: () => undefined,
    available: () => true,
    async run(ctx) {
      started.resolve(ctx);
      codes.push(await ctx.ask({ label: "이메일 코드", help: "메일로 받은 6자리", secret: true }));
      chosen.push(await ctx.choose({ label: "워크스페이스", options: WORKSPACES, multiple: true }));
      return { token: SECRET };
    },
  };
  const qr: LoginMethod = {
    ...email,
    id: "qr",
    label: "QR",
    run(ctx) {
      ctx.show({
        kind: "qr",
        data: QR_DATA,
        caption: QR_CAPTION,
        expiresAt: clock.clock.now() + QR_LIFETIME_MS,
      });
      started.resolve(ctx);
      return result.promise;
    },
  };
  const definition = fakeDefinition("slack", { logins: [email, qr] });
  return { definition, codes, chosen, started: started.promise, finish: result.resolve };
}

/** The app at the method question of `stepMethods`, on a terminal of `size`. */
export async function toMethods(
  clock: ReturnType<typeof manualClock>,
  size?: { readonly columns: number; readonly rows: number },
) {
  const methods = stepMethods(clock);
  const app = await launchConnect([methods.definition], [], {
    clock: clock.clock,
    ...(size === undefined ? {} : { size }),
  });
  await waitPrompt(app.tui, ">");
  app.tui.submit("/연결 슬랙");
  await waitPrompt(app.tui, "[슬랙 연결: Workspace] >");
  app.tui.submit("team-a");
  await waitPrompt(app.tui, "[슬랙 연결: 로그인 방법] >");
  return { app, methods };
}
