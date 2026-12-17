import { afterEach, describe, expect, test } from "bun:test";
import { qrRows } from "../../auth/qr.ts";
import { decodeRows } from "../../auth/qr.test-support.ts";
import { readConfig } from "../../config/file.ts";
import { manualClock } from "../../tui/clock.test-support.ts";
import {
  launchConnect,
  transcript,
  waitPrompt,
  type Connecting,
  type Tui,
} from "../../tui/connect.test-support.ts";
import { createDiscordService } from "./adapter.ts";
import { confirmOnPhone, QR_CAPTION, QR_NOTICE } from "./qr-login.ts";
import {
  FAKE_TOKEN,
  manualTimers,
  startFakeRemoteAuth,
  type FakeRemoteAuth,
} from "./remote-auth.test-support.ts";

const USER_TOKEN_NOTICE_START = "Using a user token makes termsg a self-bot";
let app: Connecting | undefined;
let fake: FakeRemoteAuth | undefined;

afterEach(async () => {
  await app?.cleanup();
  await fake?.stop();
  app = undefined;
  fake = undefined;
});

/** The real app with Discord pointed at a fake remote-auth server, at the login method question. */
async function toMethod() {
  const timers = manualTimers();
  const server = startFakeRemoteAuth();
  fake = server;
  const clock = manualClock(timers.start);
  const launched = await launchConnect(
    [createDiscordService(server.endpoints(timers.timers))],
    [],
    {
      clock: clock.clock,
    },
  );
  app = launched;
  const { tui } = launched;
  await waitPrompt(tui, ">");
  tui.submit("/연결 디코");
  await waitPrompt(tui, "[디코 연결: 로그인 방법] >");
  return { tui, server, launched };
}

/** Enter picks QR; the notice is confirmed with 예; resolves once the QR is drawn. */
async function toQr() {
  const at = await toMethod();
  at.tui.submit("");
  await at.tui.waitFor((t) => t.includes(QR_NOTICE), "the QR notice");
  await at.tui.waitFor(() => at.tui.inputLine().includes("예"), "the confirm prompt");
  at.tui.submit("예");
  await at.tui.waitFor((t) => t.includes("남은 시간"), "the QR countdown");
  return at;
}

/** The QR rows as drawn between the caption and the countdown, cut to the width of `data`'s code. */
function drawnQr(tui: Tui, data: string): readonly string[] {
  const lines = tui.screen.lines();
  const caption = lines.findLastIndex((line) => line.trimEnd() === QR_CAPTION);
  const remaining = lines.findIndex((line, index) => index > caption && line.startsWith("남은"));
  const width = Bun.stringWidth(qrRows(data)[0] ?? "");
  return lines.slice(caption + 1, remaining).map((row) => row.slice(0, width));
}

describe("connecting Discord by QR in the TUI", () => {
  test("QR is the default; the QR decodes to /ra/<fingerprint>; the token is stored", async () => {
    const { tui, server, launched } = await toQr();
    const [session] = await server.qrReady(1);
    const url = `https://discord.com/ra/${session?.fingerprint ?? "?"}`;
    expect(decodeRows(drawnQr(tui, url))).toBe(url);
    expect(tui.screen.text()).toContain("남은 시간 2:05");

    await server.scan();
    await tui.waitFor((t) => t.includes(confirmOnPhone("user")), "the confirm text");
    server.approve();
    await tui.waitFor((t) => t.includes("디코 연결됨 (user)"), "the connected notice");
    await waitPrompt(tui, ">");

    expect(launched.store.entries().get("discord:token")).toBe(FAKE_TOKEN);
    const saved = (await readConfig(launched.configDir)).services.get("discord");
    expect(saved?.fields).toEqual({ tokenType: "user" });
    expect(transcript(tui)).not.toContain(FAKE_TOKEN);
    expect(transcript(tui)).not.toContain(USER_TOKEN_NOTICE_START);
    expect(transcript(tui).split(QR_NOTICE)).toHaveLength(2);
  });

  test("/취소 while the QR is shown closes the socket and saves nothing", async () => {
    const { tui, server, launched } = await toQr();
    await server.qrReady(1);
    tui.submit("/취소");
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await server.allClosed();
    expect(launched.store.entries().size).toBe(0);
    expect((await readConfig(launched.configDir)).services.size).toBe(0);
  });

  test("직접 입력 still asks the token and its type, then the user-token notice", async () => {
    const { tui, server, launched } = await toMethod();
    tui.submit("직접 입력");
    await waitPrompt(tui, "[디코 연결: Token] >");
    tui.submit(FAKE_TOKEN);
    await tui.waitFor(() => tui.inputLine().startsWith("[디코 연결: Token type"), "the type");
    tui.submit("user");
    await tui.waitFor((t) => t.includes(USER_TOKEN_NOTICE_START), "the user-token notice");
    await tui.waitFor(() => tui.inputLine().includes("예"), "the confirm prompt");
    tui.submit("예");
    await tui.waitFor((t) => t.includes("디코 연결됨 (user)"), "the connected notice");
    expect(launched.store.entries().get("discord:token")).toBe(FAKE_TOKEN);
    expect(server.sessions).toHaveLength(0);
  });
});
