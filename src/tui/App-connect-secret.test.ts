import { afterEach, describe, expect, test } from "bun:test";
import type { Adapter } from "../core/adapter.ts";
import {
  fakeDefinition,
  launchConnect,
  SECRET,
  transcript,
  waitPrompt,
  type Connecting,
  type Tui,
} from "./connect.test-support.ts";
import { KEYS } from "./terminal.test-support.ts";

let current: Connecting | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

/** Starts `/연결 <service>` and leaves the secret typed, unsent, in the Token field. */
async function typeSecret(tui: Tui, service: string) {
  tui.submit(`/연결 ${service}`);
  await waitPrompt(tui, `[${service} 연결: Workspace] >`);
  tui.submit("team-a");
  await waitPrompt(tui, `[${service} 연결: Token] >`);
  tui.press(SECRET);
  await waitPrompt(tui, `[${service} 연결: Token] > ${"•".repeat(SECRET.length)}`);
}

function expectNoSecret(app: Connecting) {
  expect(transcript(app.tui)).not.toContain(SECRET);
  expect(app.tui.screen.raw()).not.toContain(SECRET);
}

describe("a secret typed but not sent", () => {
  test("is cleared by Esc: Enter then sends nothing and ↑ never recalls it", async () => {
    current = await launchConnect([fakeDefinition("slack")]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    await typeSecret(tui, "슬랙");
    tui.press(KEYS.escape);
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await waitPrompt(tui, ">");
    tui.press(KEYS.enter);
    tui.press(KEYS.up);
    await waitPrompt(tui, "> /연결 슬랙");
    tui.press(KEYS.up);
    await tui.waitFor(() => tui.inputLine() === "> /연결 슬랙", "nothing older");
    expectNoSecret(current);
  });

  test("from inside a chat, never reaches the chat's send", async () => {
    const sent: string[] = [];
    const base = fakeDefinition("slack");
    const slack = fakeDefinition("slack", {
      create: (ctx) => {
        const adapter: Adapter = base.create(ctx);
        return {
          ...adapter,
          send: (chatId, text) => {
            sent.push(text);
            return adapter.send(chatId, text);
          },
        };
      },
    });
    current = await launchConnect([slack, fakeDefinition("mail")], ["slack"]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/슬랙 #general");
    await waitPrompt(tui, "[슬랙 → #general] >");
    await typeSecret(tui, "메일");
    tui.press(KEYS.escape);
    await tui.waitFor((t) => t.includes("연결을 취소했어요"), "the cancel notice");
    await waitPrompt(tui, "[슬랙 → #general] >");
    tui.press("/홈");
    await waitPrompt(tui, "[슬랙 → #general] > /홈");
    // A send would start as this Enter is handled, before the home screen it leads to.
    tui.press(KEYS.enter);
    await waitPrompt(tui, ">");
    expect(sent).toEqual([]);
    expectNoSecret(current);
  });

  test("gets no suggestions: /연 lists no commands and Enter answers the field with it", async () => {
    current = await launchConnect([fakeDefinition("slack")]);
    const { tui } = current;
    await waitPrompt(tui, ">");
    tui.submit("/연결 슬랙");
    await waitPrompt(tui, "[슬랙 연결: Workspace] >");
    tui.submit("team-a");
    await waitPrompt(tui, "[슬랙 연결: Token] >");
    tui.press("/연");
    await waitPrompt(tui, "[슬랙 연결: Token] > ••");
    expect(tui.live().list).toEqual([]);
    tui.press(KEYS.enter);
    await tui.waitFor((t) => t.includes("슬랙 연결 실패: auth"), "the rejected answer");
    expect(transcript(tui)).not.toContain("1. 슬랙");
  });
});
