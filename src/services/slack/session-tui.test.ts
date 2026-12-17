import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fakeBrowser, type FakeBrowser } from "../../auth/cookie-login.test-support.ts";
import { readConfig } from "../../config/file.ts";
import type { ServiceDefinition } from "../../core/adapter.ts";
import {
  launchConnect,
  transcript,
  waitPrompt,
  type Connecting,
} from "../../tui/connect.test-support.ts";
import { KEYS } from "../../tui/terminal.test-support.ts";
import { startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { createSlackService } from "./service.ts";
import { CAPTCHA_TEXT } from "./session-email.ts";
import {
  D_COOKIE,
  EMAIL,
  EMAIL_CODE,
  serveSignIn,
  sessionTokenOf,
} from "./session.test-support.ts";

const FAKE_BROWSER_PATH = "/Applications/Fake.app/Contents/MacOS/Fake";
const BROWSER_TOKEN = "xoxc-9-9-9-captcha";
const SESSION_LABELS = ["Session token", "Session cookie", "Login User-Agent", "Workspace domain"];

let mock: SlackMock;
let browser: FakeBrowser | undefined;
let current: Connecting | undefined;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
});

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
  await browser?.stop();
  browser = undefined;
  await mock.stop();
});

/** The real Slack definition on the mock; a CAPTCHA opens `browser`, which sends the token on every tick. */
function slackOnMock(): ServiceDefinition {
  const fake = browser;
  const options = mock.options();
  const service = createSlackService(
    fake === undefined
      ? options
      : {
          ...options,
          browser: {
            launch: fake.launch,
            tick: async () => {
              fake.pageEvent("Network.requestWillBeSent", {
                request: { url: options.signinUrl, postData: `token=${BROWSER_TOKEN}` },
              });
            },
          },
        },
  );
  const logins = (service.logins ?? []).map((login) => ({
    ...login,
    run: (ctx: Parameters<typeof login.run>[0]) =>
      login.run({ ...ctx, browserPath: FAKE_BROWSER_PATH }),
  }));
  return { ...service, logins };
}

async function startEmailLogin() {
  current = await launchConnect([slackOnMock()]);
  const { tui } = current;
  await waitPrompt(tui, ">");
  tui.submit("/연결 슬랙");
  await waitPrompt(tui, "[슬랙 연결: 로그인 방법] >");
  tui.press(KEYS.enter);
  await waitPrompt(tui, "[슬랙 연결: 예/아니오] >");
  expect(transcript(tui)).toContain("비공식 방식이에요");
  tui.submit("예");
  await waitPrompt(tui, "[슬랙 연결: 이메일] >");
  tui.submit(EMAIL);
  return current;
}

describe("/연결 슬랙 with 이메일 코드", () => {
  test("email, code and workspace connect without any Client ID or token prompt", async () => {
    serveSignIn(mock);
    const app = await startEmailLogin();
    const { tui } = app;
    await waitPrompt(tui, "[슬랙 연결: 이메일 인증 코드] >");
    tui.submit(EMAIL_CODE);
    await waitPrompt(tui, "[슬랙 연결: 워크스페이스] >");
    expect(transcript(tui)).toContain("2. Side project (side-project)");
    tui.press(KEYS.enter);
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (owner @ Acme)"), "the connected notice");

    expect(app.store.entries().get("slack:sessionToken")).toBe(sessionTokenOf("T1"));
    expect(app.store.entries().get("slack:sessionCookie")).toBe(D_COOKIE);
    const fields = (await readConfig(app.configDir)).services.get("slack")?.fields;
    expect(Object.keys(fields ?? {}).toSorted()).toEqual(["teamDomain", "userAgent"]);
    const shown = transcript(tui);
    for (const hidden of [
      "Client ID",
      "xoxp-",
      "xapp-",
      EMAIL_CODE,
      D_COOKIE,
      sessionTokenOf("T1"),
    ]) {
      expect(shown).not.toContain(hidden);
    }
  });

  test("a CAPTCHA switches to the browser login and connects with what it captured", async () => {
    serveSignIn(mock, { captcha: true });
    browser = fakeBrowser({ cookies: [[{ name: "d", value: D_COOKIE, domain: "127.0.0.1" }]] });
    const app = await startEmailLogin();
    await app.tui.waitFor((t) => t.includes("슬랙 연결됨 (owner @ Acme)"), "the connected notice");

    expect(transcript(app.tui)).toContain(CAPTCHA_TEXT);
    expect(browser.opened).toEqual([mock.options().signinUrl]);
    expect(app.store.entries().get("slack:sessionToken")).toBe(BROWSER_TOKEN);
    expect(mock.callsTo("signup.confirmEmail")).toHaveLength(0);
  });
});

describe("/연결 슬랙 with 직접 입력", () => {
  async function manual() {
    current = await launchConnect([slackOnMock()]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: 로그인 방법] >");
    tui.submit("직접 입력");
    await waitPrompt(tui, "[슬랙 연결: User OAuth Token (xoxp-...)] >");
    return current;
  }

  test("asks only the user and app tokens", async () => {
    const app = await manual();
    app.tui.submit("xoxp-manual");
    await waitPrompt(app.tui, "[슬랙 연결: App-Level Token (xapp-...)] >");
    app.tui.press(KEYS.enter);
    await app.tui.waitFor((t) => t.includes("슬랙 연결됨 (owner @ Acme)"), "the connected notice");

    expect(app.store.entries().get("slack:userToken")).toBe("xoxp-manual");
    for (const label of SESSION_LABELS) expect(transcript(app.tui)).not.toContain(label);
  });

  test("an empty user token is rejected and nothing is saved", async () => {
    const app = await manual();
    app.tui.press(KEYS.enter);
    await waitPrompt(app.tui, "[슬랙 연결: App-Level Token (xapp-...)] >");
    app.tui.press(KEYS.enter);
    await app.tui.waitFor(
      (t) => t.includes("슬랙 연결 실패: auth: the Slack userToken (xoxp-) is missing"),
      "the failure",
    );

    expect(app.store.entries().size).toBe(0);
    expect(mock.calls).toHaveLength(0);
  });
});
