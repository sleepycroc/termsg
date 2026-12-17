import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readConfig } from "../../config/file.ts";
import type { ServiceDefinition } from "../../core/adapter.ts";
import {
  launchConnect,
  transcript,
  waitPrompt,
  type Connecting,
} from "../../tui/connect.test-support.ts";
import { KEYS } from "../../tui/terminal.test-support.ts";
import { browse, occupyLoopbackPort, startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { createSlackService } from "./service.ts";

let mock: SlackMock;
let current: Connecting | undefined;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
  mock.handle("oauth.v2.access", () => ({ ok: true, authed_user: { access_token: "xoxp-test" } }));
});

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
  await mock.stop();
});

/** The real Slack definition on the mock, with `browse` as the owner's browser for OAuth. */
function slackOnMock(options = mock.options()): ServiceDefinition {
  const service = createSlackService(options);
  const logins = (service.logins ?? []).map((login) =>
    login.id === "oauth"
      ? {
          ...login,
          run: (ctx: Parameters<typeof login.run>[0]) => login.run({ ...ctx, openUrl: browse }),
        }
      : login,
  );
  return { ...service, logins };
}

async function loginWithOAuth(definition: ServiceDefinition) {
  current = await launchConnect([definition]);
  const { tui } = current;
  await waitPrompt(tui, ">");
  tui.submit("/연결 슬랙");
  await waitPrompt(tui, "[슬랙 연결: 로그인 방법] >");
  tui.submit("공식 앱(OAuth)");
  await waitPrompt(tui, "[슬랙 연결: Slack 앱 Client ID] >");
  tui.submit("123.456");
  return current;
}

async function expectNothingSaved(app: Connecting) {
  expect(app.store.entries().size).toBe(0);
  expect((await readConfig(app.configDir)).services.size).toBe(0);
}

describe("/연결 슬랙 with 공식 앱(OAuth)", () => {
  test("saves the user token from oauth.v2.access, still asks the app token, and connects", async () => {
    const app = await loginWithOAuth(slackOnMock());
    const { tui } = app;
    await waitPrompt(tui, "[슬랙 연결: App-Level Token (xapp-...)] >");
    expect(transcript(tui)).toContain("App-Level Token (xapp-...) (선택)");
    tui.press(KEYS.enter);
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (owner @ Acme)"), "the connected notice");

    expect(app.store.entries().get("slack:userToken")).toBe("xoxp-test");
    expect(mock.callsTo("auth.test")[0]?.authorization).toBe("Bearer xoxp-test");
    expect((await readConfig(app.configDir)).oauth).toEqual({ slack: { clientId: "123.456" } });
    expect(transcript(tui)).not.toContain("xoxp-test");
    expect(tui.screen.raw()).not.toContain("xoxp-test");
  });

  test("invalid_code shows the error and saves nothing", async () => {
    mock.handle("oauth.v2.access", () => ({ ok: false, error: "invalid_code" }));
    const app = await loginWithOAuth(slackOnMock());
    await app.tui.waitFor(
      (t) => t.includes("슬랙 연결 실패: auth: Slack oauth.v2.access failed: invalid_code"),
      "the failure",
    );
    await waitPrompt(app.tui, ">");
    await expectNothingSaved(app);
  });

  test("a busy callback port shows the port notice and saves nothing", async () => {
    const taken = occupyLoopbackPort();
    try {
      const app = await loginWithOAuth(slackOnMock({ ...mock.options(), loginPort: taken.port }));
      await app.tui.waitFor(
        (t) => t.includes(`슬랙 연결 실패: unavailable: ${taken.port} 포트를 쓰는 중이에요`),
        "the port notice",
      );
      await expectNothingSaved(app);
    } finally {
      await taken.release();
    }
  });
});
