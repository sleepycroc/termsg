import { describe, expect, test } from "bun:test";
import { chat, feed, message, type } from "../core/fixtures.test-support.ts";
import { helpEntries } from "../core/input.ts";
import type { Step } from "../core/navigation.ts";
import { start } from "../core/navigator.ts";
import { bodyLines, clock, screenTitle } from "./lines.ts";
import { applyOutputs, initialScreen, submitted, type Screen } from "./screen.ts";

const MOM = chat("kakao", "엄마", 2, 30);
const GAME = chat("discord", "게임방", 4, 20);
const CLASS = chat("kakao", "대학동기방", 5, 10);

const home = feed(start(), { kind: "homeLoaded", chats: [MOM, GAME, CLASS], failures: [] });
const homeScreen = [start(), home].reduce(
  (screen, step) => applyOutputs(screen, step.output),
  initialScreen,
);

/** Submits `line` on `screen` the way the session does: clear, then apply the step. */
function submit(screen: Screen, from: Step, line: string): { screen: Screen; step: Step } {
  const step = type(from, line);
  return { screen: applyOutputs(submitted(screen), step.output), step };
}

const texts = (screen: Screen) => bodyLines(screen).map((line) => line.text);

describe("screen model", () => {
  test("the home timeline fills the body under its header", () => {
    expect(screenTitle(homeScreen)).toBe("전체 대화");
    expect(texts(homeScreen)).toEqual([
      "1. [카톡] 엄마 (2) · 엄마 마지막",
      "2. [디코] 게임방 (4) · 게임방 마지막",
      "3. [카톡] 대학동기방 (5) · 대학동기방 마지막",
    ]);
  });

  test("a header starts a new screen with an empty body", () => {
    const { screen } = submit(homeScreen, home, "/카톡");
    expect(screenTitle(screen)).toBe("카톡");
    expect(texts(screen)).toEqual([]);
    expect(screen.id).toBeGreaterThan(homeScreen.id);
  });

  test("an incoming message updates unread and preview in place and goes to the status line", () => {
    const incoming = message("discord", GAME.id, "11시 가능", 40);
    const step = feed(home, {
      kind: "incoming",
      service: "discord",
      event: { type: "message", message: incoming },
    });
    const screen = applyOutputs(homeScreen, step.output);
    expect(texts(screen)).toEqual([
      "1. [카톡] 엄마 (2) · 엄마 마지막",
      "2. [디코] 게임방 (5) · 11시 가능",
      "3. [카톡] 대학동기방 (5) · 대학동기방 마지막",
    ]);
    expect(screen.status).toEqual([`[디코 게임방] ${GAME.id}: 11시 가능`]);
    expect(screen.id).toBe(homeScreen.id);
  });

  test("candidates replace the body with exactly their numbered rows and a hint", () => {
    const { screen } = submit(homeScreen, home, "방");
    expect(texts(screen)).toEqual([
      "1. [디코] 게임방 (4) · 게임방 마지막",
      "2. [카톡] 대학동기방 (5) · 대학동기방 마지막",
    ]);
    expect(screen.status).toEqual(["'방'와 맞는 대화가 여러 개예요. 번호로 골라 주세요."]);
  });

  test("the next submitted line restores the body that candidates covered", () => {
    const ambiguous = submit(homeScreen, home, "방");
    const { screen } = submit(ambiguous.screen, ambiguous.step, "없는이름");
    expect(texts(screen)).toEqual(texts(homeScreen));
    expect(screen.status).toEqual(["'없는이름'와 맞는 대화가 없어요."]);
  });

  test("help replaces the body under 도움말 with every entry until the next line", () => {
    const help = submit(homeScreen, home, "/도움");
    expect(screenTitle(help.screen)).toBe("도움말");
    expect(texts(help.screen)).toHaveLength(helpEntries().length);
    const { screen } = submit(help.screen, help.step, "");
    expect(screenTitle(screen)).toBe("전체 대화");
    expect(texts(screen)).toEqual(texts(homeScreen));
  });

  test("several failures of one step all stay on the status line", () => {
    const failing = feed(start(), {
      kind: "homeLoaded",
      chats: [MOM],
      failures: [
        { service: "slack", kind: "network", message: "offline" },
        { service: "mail", kind: "auth", message: "expired" },
      ],
    });
    const screen = applyOutputs(applyOutputs(initialScreen, start().output), failing.output);
    expect(screen.status).toEqual(["[슬랙] network: offline", "[메일] auth: expired"]);
  });

  test("a submitted line clears the status line", () => {
    const noted = submit(homeScreen, home, "없는이름");
    expect(noted.screen.status).not.toEqual([]);
    expect(submitted(noted.screen).status).toEqual([]);
  });

  test("messages of the open chat append to the body", () => {
    const opened = submit(homeScreen, home, "엄마");
    const first = message("kakao", MOM.id, "밥 먹었니", 50);
    const loaded = feed(opened.step, {
      kind: "messagesLoaded",
      service: "kakao",
      chatId: MOM.id,
      messages: [first],
    });
    const sent = message("kakao", MOM.id, "안녕", 60, true);
    const after = feed(loaded, { kind: "sent", message: sent });
    const screen = [loaded, after].reduce((s, step) => applyOutputs(s, step.output), opened.screen);
    expect(screenTitle(screen)).toBe("카톡 · 엄마");
    expect(texts(screen)).toEqual([
      `${MOM.id} ${clock(first.sentAt)}  밥 먹었니`,
      `나 ${clock(sent.sentAt)}  안녕`,
    ]);
  });
});
