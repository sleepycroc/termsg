import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { encryptCookieV10, fakeSystem } from "../../auth/app-import/fake-system.test-support.ts";
import { deriveSafeStorageKey } from "../../auth/app-import/keychain.ts";
import { readConfig } from "../../config/file.ts";
import {
  launchConnect,
  transcript,
  waitPrompt,
  type Connecting,
} from "../../tui/connect.test-support.ts";
import { createDiscordService } from "./adapter.ts";
import { json, ME, startMockDiscord, type MockDiscord } from "./mock.test-support.ts";

const USER_TOKEN_NOTICE_START = "Using a user token makes termsg a self-bot";
const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAA.BBBBBB.CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC";
const KEY = deriveSafeStorageKey("termsg-test");
const BLOB = "dQw4w9WgXcQ:" + Buffer.from(encryptCookieV10(TOKEN, KEY)).toString("base64");
const HOME = "/Users/test";
const LEVELDB = HOME + "/Library/Application Support/Discord/Local Storage/leveldb";

function discordSystem(overrides: Parameters<typeof fakeSystem>[0] = {}) {
  return fakeSystem({
    home: HOME,
    keychain: { "Discord Safe Storage": "termsg-test" },
    dirs: { [LEVELDB]: ["000003.log"] },
    files: { [LEVELDB + "/000003.log"]: "noise " + BLOB + " tail" },
    ...overrides,
  });
}

let mock: MockDiscord;
let app: Connecting | undefined;

beforeEach(() => {
  mock = startMockDiscord({ "GET /users/@me": () => json(ME) });
});

afterEach(async () => {
  await app?.cleanup();
  app = undefined;
  await mock.stop();
});

function serviceWith(importSystem: ReturnType<typeof fakeSystem>) {
  return createDiscordService({ ...mock.endpoints(), importSystem });
}

async function toMethod(importSystem: ReturnType<typeof fakeSystem>) {
  app = await launchConnect([serviceWith(importSystem)]);
  const { tui } = app;
  await waitPrompt(tui, ">");
  tui.submit("/연결 디코");
  await waitPrompt(tui, "[디코 연결: 로그인 방법] >");
  return app;
}

describe("/연결 디코 with 맥 앱에서 가져오기", () => {
  test("imports and decrypts the Discord app token, then stores it like the QR login", async () => {
    const launched = await toMethod(discordSystem());
    const { tui } = launched;
    expect(transcript(tui)).toContain("맥에 로그인된 앱에서 가져오기");
    tui.submit("import");
    await tui.waitFor((t) => t.includes("계정이 정지될 수 있어요"), "the self-bot notice");
    expect(transcript(tui)).toContain("키체인 접근 허용");
    await tui.waitFor(() => tui.inputLine().includes("예"), "the confirm prompt");
    tui.submit("예");
    await tui.waitFor((t) => t.includes("디코 연결됨 (me)"), "the connected notice");

    expect(launched.store.entries().get("discord:token")).toBe(TOKEN);
    expect((await readConfig(launched.configDir)).services.get("discord")?.fields).toEqual({
      tokenType: "user",
    });
    expect(transcript(tui)).not.toContain(TOKEN);
    expect(transcript(tui)).not.toContain(USER_TOKEN_NOTICE_START);
  });

  test("fails cleanly when the keychain prompt is denied", async () => {
    const launched = await toMethod(discordSystem({ keychain: {} }));
    const { tui } = launched;
    tui.submit("import");
    await tui.waitFor(() => tui.inputLine().includes("예"), "the confirm prompt");
    tui.submit("예");
    await tui.waitFor((t) => t.includes("디코 연결 실패: permission:"), "the keychain failure");
    expect(transcript(tui)).toContain("직접 입력");
    expect(launched.store.entries().size).toBe(0);
  });
});
