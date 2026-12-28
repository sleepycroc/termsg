import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { encryptCookieV10, fakeSystem } from "../../auth/app-import/fake-system.test-support.ts";
import { deriveSafeStorageKey } from "../../auth/app-import/keychain.ts";
import { readConfig } from "../../config/file.ts";
import {
  launchConnect,
  transcript,
  waitPrompt,
  type Connecting,
} from "../../tui/connect.test-support.ts";
import { KEYS } from "../../tui/terminal.test-support.ts";
import { startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { createSlackService } from "./service.ts";

const TOKEN = "xoxc-1-2-3-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TOKEN2 = "xoxc-9-9-9-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const D_VALUE = "d-cookie-opaque-value";
const KEY = deriveSafeStorageKey("termsg-test");
const HOME = "/Users/test";
const SLACK = HOME + "/Library/Application Support/Slack";
const LEVELDB = SLACK + "/Local Storage/leveldb";
const CONFIG = JSON.stringify({
  teams: {
    T1: { id: "T1", name: "Acme", domain: "acme", token: TOKEN },
    T2: { id: "T2", name: "Beta Co", domain: "beta", token: TOKEN2 },
  },
});

function cookiesDb(): Uint8Array {
  const db = new Database(":memory:");
  db.run("CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB)");
  db.query("INSERT INTO cookies VALUES (?, ?, ?)").run(
    ".slack.com",
    "d",
    encryptCookieV10(D_VALUE, KEY),
  );
  const bytes = db.serialize();
  db.close();
  return bytes;
}

function slackSystem(overrides: Parameters<typeof fakeSystem>[0] = {}) {
  return fakeSystem({
    home: HOME,
    keychain: { "Slack Safe Storage": "termsg-test" },
    dirs: { [SLACK]: ["Local Storage"], [LEVELDB]: ["000005.log"] },
    files: { [LEVELDB + "/000005.log"]: CONFIG, [SLACK + "/Network/Cookies"]: cookiesDb() },
    ...overrides,
  });
}

let mock: SlackMock;
let current: Connecting | undefined;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
});

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
  await mock.stop();
});

function serviceWith(importSystem: ReturnType<typeof fakeSystem>) {
  return createSlackService({ ...mock.options(), importSystem });
}

describe("/연결 슬랙 with 맥 앱에서 가져오기", () => {
  test("imports the Slack app session, picks a workspace, and stores it like a session login", async () => {
    current = await launchConnect([serviceWith(slackSystem())]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: 로그인 방법] >");
    expect(transcript(tui)).toContain("맥에 로그인된 앱에서 가져오기");
    tui.submit("import");
    await waitPrompt(tui, "[슬랙 연결: 예/아니오] >");
    expect(transcript(tui)).toContain("비공식 방식이에요");
    expect(transcript(tui)).toContain("키체인 접근 허용");
    tui.submit("예");
    await waitPrompt(tui, "[슬랙 연결: 워크스페이스] >");
    expect(transcript(tui)).toContain("1. Acme (acme)");
    expect(transcript(tui)).toContain("2. Beta Co (beta)");
    tui.press(KEYS.enter);
    await tui.waitFor((t) => t.includes("슬랙 연결됨 (owner @ Acme)"), "the connected notice");

    expect(current.store.entries().get("slack:sessionToken")).toBe(TOKEN);
    expect(current.store.entries().get("slack:sessionCookie")).toBe(D_VALUE);
    const fields = (await readConfig(current.configDir)).services.get("slack")?.fields;
    expect(Object.keys(fields ?? {}).toSorted()).toEqual(["teamDomain", "userAgent"]);
    expect(fields?.["teamDomain"]).toBe("acme");
    const shown = transcript(tui);
    for (const secret of [TOKEN, TOKEN2, D_VALUE]) expect(shown).not.toContain(secret);
  });

  test("fails cleanly when the keychain prompt is denied", async () => {
    const denied = slackSystem({ keychain: {} });
    current = await launchConnect([serviceWith(denied)]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: 로그인 방법] >");
    tui.submit("import");
    await waitPrompt(tui, "[슬랙 연결: 예/아니오] >");
    tui.submit("예");
    await tui.waitFor((t) => t.includes("슬랙 연결 실패: permission:"), "the keychain failure");
    expect(transcript(tui)).toContain("이메일 코드");
    expect(current.store.entries().size).toBe(0);
  });
});
