import { describe, expect, test } from "bun:test";
import {
  flowChoiceProvider,
  NO_CHOICE,
  NO_MATCH,
  serviceProvider,
  stubContext,
  suggestions,
  type ServiceStatus,
  type SuggestContext,
} from "./suggest.ts";

const STATUSES: readonly ServiceStatus[] = [
  { service: "imessage", state: { kind: "disconnected" } },
  { service: "slack", state: { kind: "connected", account: "team-a-bot" } },
  { service: "discord", state: { kind: "error", errorKind: "auth" } },
];

function contextWith(choices: readonly string[] | undefined): SuggestContext {
  return { ...stubContext([]), services: () => STATUSES, flowChoices: () => choices };
}

const rows = (text: string, context: SuggestContext) =>
  suggestions(text, context)?.items.map(
    (item) => `${item.label}|${item.description}|${item.value}`,
  );

describe("the service provider", () => {
  test("/연결 lists every service with its status, filling the Korean name", () => {
    expect(rows("/연결 ", contextWith(undefined))).toEqual([
      "문자|○ 연결 안 됨|/연결 문자",
      "슬랙|● 연결됨 (team-a-bot)|/연결 슬랙",
      "디코|! 오류: auth|/연결 디코",
    ]);
  });

  test("/연결해제 lists only the services with a saved account, keeping the typed word", () => {
    expect(rows("/logout ", contextWith(undefined))).toEqual([
      "슬랙|● 연결됨 (team-a-bot)|/logout 슬랙",
      "디코|! 오류: auth|/logout 디코",
    ]);
  });

  test("the service word filters by any of its names, prefix matches first", () => {
    expect(rows("/connect s", contextWith(undefined))?.map((row) => row.split("|")[0])).toEqual([
      "문자",
      "슬랙",
      "디코",
    ]);
  });

  test.each(["/연결", "/카톡 ", "/연결 슬랙 x", "연결 "])("%j is not its text", (text) => {
    expect(serviceProvider(text, contextWith(undefined))).toBeUndefined();
  });
});

describe("the flow choice provider", () => {
  test("passes when no flow waits", () => {
    expect(flowChoiceProvider("", contextWith(undefined))).toBeUndefined();
  });

  test("a waiting flow's choices win over the commands, services with their status", () => {
    const context = contextWith(["문자", "슬랙", "디코"]);
    expect(rows("", context)?.[1]).toBe("슬랙|● 연결됨 (team-a-bot)|슬랙");
    expect(rows("sla", context)).toEqual(["슬랙|● 연결됨 (team-a-bot)|슬랙"]);
    expect(suggestions("/", context)).toEqual({ items: [], emptyText: NO_CHOICE });
    expect(suggestions("/", contextWith(undefined))?.emptyText).toBe(NO_MATCH);
  });

  test("plain answers run as typed", () => {
    expect(suggestions("아", contextWith(["예", "아니오"]))?.items).toEqual([
      { label: "아니오", description: "", value: "아니오", runs: true },
    ]);
  });
});
