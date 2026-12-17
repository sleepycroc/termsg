import { describe, expect, test } from "bun:test";
import { only, type } from "./fixtures.test-support.ts";
import { isCancel, parseInput } from "./input.ts";
import { noticeText } from "./labels.ts";
import { home } from "./navigator.test-support.ts";

describe("parsing /연결, /연결해제 and /취소", () => {
  test.each([
    ["/연결", undefined],
    ["/connect", undefined],
    ["/login 슬랙", "slack"],
    ["/연결 SMS", "imessage"],
    ["/연결 kakaotalk", "kakao"],
  ] as const)("%s connects %s", (line, service) => {
    expect(parseInput(line)).toEqual({ kind: "command", command: { name: "connect", service } });
  });

  test.each(["/연결해제 메일", "/disconnect mail", "/logout email"])(
    "%s disconnects mail",
    (line) => {
      expect(parseInput(line)).toEqual({
        kind: "command",
        command: { name: "disconnect", service: "mail" },
      });
    },
  );

  test("/연결해제 without a service and an unknown service are typed problems", () => {
    expect(parseInput("/연결해제")).toEqual({
      kind: "invalid",
      problem: { kind: "missingService" },
    });
    expect(parseInput("/연결 라인")).toEqual({
      kind: "invalid",
      problem: { kind: "unknownService", word: "라인" },
    });
  });

  test("only /취소 and /cancel are a cancel", () => {
    expect([" /취소 ", "/CANCEL", "취소", "//취소", "/취소하기"].map(isCancel)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("the navigator hands account commands to the front end", () => {
  test("/연결 카톡 stays on the screen and carries the request", () => {
    const step = type(home(), "/연결 카톡");
    expect(step.account).toEqual({ name: "connect", service: "kakao" });
    expect(step.state.view).toEqual({ kind: "home" });
    expect(step.effects).toEqual([]);
  });

  test("/연결해제 alone, an unknown service and a stray /취소 only print notices", () => {
    const texts = ["/연결해제", "/연결 라인", "/취소"].map((line) => {
      const step = type(home(), line);
      expect(step.account).toBeUndefined();
      return only(step, "notice").map((output) => noticeText(output.notice));
    });
    expect(texts).toEqual([
      ["어떤 서비스를 해제할지 적어 주세요 (예: /연결해제 슬랙)"],
      ["모르는 서비스예요: 라인 (/연결 로 목록 보기)"],
      ["취소할 연결이 없어요."],
    ]);
  });
});
