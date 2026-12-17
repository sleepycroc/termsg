import { afterEach, describe, expect, test } from "bun:test";
import { readConfig } from "../config/file.ts";
import { AdapterError } from "../core/errors.ts";
import { MASK, TUI_TEXTS } from "./account-texts.ts";
import {
  fakeDefinition,
  footer,
  gatedLogin,
  launchConnect,
  LOGIN_URL,
  SECRET,
  transcript,
  waitPrompt,
  WRONG_SECRET,
  type Connecting,
} from "./connect.test-support.ts";
import { KEYS } from "./terminal.test-support.ts";

let current: Connecting | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const WAITING = `${TUI_TEXTS.loginWaiting} ${TUI_TEXTS.loginUrlHint}`;

async function toMethod(gate: ReturnType<typeof gatedLogin>) {
  current = await launchConnect([fakeDefinition("slack", { logins: [gate.login] })]);
  const { tui } = current;
  await waitPrompt(tui, ">");
  tui.submit("/연결 슬랙");
  await waitPrompt(tui, "[슬랙 연결: Workspace] >");
  tui.submit("team-a");
  await waitPrompt(tui, "[슬랙 연결: 로그인 방법] >");
  return current;
}

async function toWaiting(gate: ReturnType<typeof gatedLogin>) {
  const app = await toMethod(gate);
  app.tui.press(KEYS.enter);
  await gate.started;
  await app.tui.waitFor(
    () => app.tui.live().top.includes("로그인 기다리는 중…"),
    "the login status",
  );
  return app;
}

function expectNothingSaved(app: Connecting) {
  expect(app.store.entries().size).toBe(0);
  return readConfig(app.configDir).then((config) => expect(config.services.size).toBe(0));
}

describe("/연결 with a browser login", () => {
  test("offers 브라우저 and 직접 입력; Enter waits with the URL, then saves what the login filled", async () => {
    const gate = gatedLogin();
    const app = await toMethod(gate);
    const { tui } = app;
    expect(transcript(tui)).toContain("로그인 방법 [브라우저/직접 입력] — Enter 는 브라우저");
    expect(tui.live().list.map((row) => row.trim())).toEqual(["→ 브라우저", "직접 입력"]);

    tui.press(KEYS.enter);
    await tui.waitFor((t) => t.includes(LOGIN_URL), "the login URL");
    const lines = tui.screen.lines().map((line) => line.trimEnd());
    const waiting = lines.indexOf(WAITING);
    expect(lines.slice(waiting, waiting + 2)).toEqual([WAITING, LOGIN_URL]);
    await tui.waitFor(() => tui.live().top.includes("로그인 기다리는 중…"), "the login status");

    gate.finish({ token: SECRET });
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (team-a-bot)"), "the connected notice");
    await tui.waitFor(() => footer(tui).includes("슬랙"), "slack in the footer");
    expect(app.store.entries().get("slack:token")).toBe(SECRET);
    expect(transcript(tui)).not.toContain(SECRET);
  });

  test("직접 입력 asks the token by hand", async () => {
    const { tui } = await toMethod(gatedLogin());
    tui.submit("직접 입력");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    expect(transcript(tui)).not.toContain(LOGIN_URL);
  });

  test("an unavailable login asks no method", async () => {
    current = await launchConnect([
      fakeDefinition("slack", { logins: [gatedLogin({ available: () => false }).login] }),
    ]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
  });

  test("/취소 while waiting aborts the login and saves nothing", async () => {
    const gate = gatedLogin();
    const app = await toWaiting(gate);
    const ctx = await gate.started;
    app.tui.submit("/취소");
    await app.tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await waitPrompt(app.tui, ">");
    expect(ctx.signal.aborted).toBe(true);
    await expectNothingSaved(app);
  });

  test("a rejected login shows the error and saves nothing", async () => {
    const gate = gatedLogin();
    const app = await toWaiting(gate);
    gate.fail(new AdapterError("auth", "로그인을 취소했어요"));
    await app.tui.waitFor(
      (t) => t.includes("슬랙 연결 실패: auth: 로그인을 취소했어요"),
      "the failure",
    );
    await waitPrompt(app.tui, ">");
    await expectNothingSaved(app);
  });

  test("a secret the login returned is masked even when verify quotes it", async () => {
    const gate = gatedLogin();
    const app = await toWaiting(gate);
    gate.finish({ token: WRONG_SECRET });
    await app.tui.waitFor((t) => t.includes("연결 실패"), "the failure");
    expect(transcript(app.tui)).toContain(`슬랙 연결 실패: auth: token rejected: ${MASK}`);
    expect(transcript(app.tui)).not.toContain(WRONG_SECRET);
    expect(app.tui.screen.raw()).not.toContain(WRONG_SECRET);
    await expectNothingSaved(app);
  });
});
