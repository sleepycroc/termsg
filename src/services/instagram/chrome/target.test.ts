import { describe, expect, test } from "bun:test";
import { chromeTarget } from "./target.ts";

const ua = (os: string, major: number) =>
  `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
const MAC = "Macintosh; Intel Mac OS X 10_15_7";
const LINUX = "X11; Linux x86_64";

describe("the curl-impersonate target of a UA", () => {
  test.each([
    [MAC, 159, "chrome154"],
    [LINUX, 159, "chrome154"],
    [MAC, 162, "chrome154"],
    [MAC, 152, "chrome152_macos"],
    [LINUX, 152, "chrome152"],
    [MAC, 153, "chrome152_macos"],
    [LINUX, 142, "chrome142"],
  ])("%s Chrome %i uses %s", (os, major, target) => {
    expect(chromeTarget(ua(os, major))).toBe(target);
  });

  test.each([
    [LINUX, 141],
    [MAC, 163],
  ])("%s Chrome %i is refused with the profile text", (os, major) => {
    expect(() => chromeTarget(ua(os, major))).toThrow(
      `브라우저 크롬 ${major} 버전에 맞는 네트워크 프로필이 없어요. termsg를 업데이트해 주세요`,
    );
  });

  test("a Windows UA is refused with its own text", () => {
    expect(() => chromeTarget(ua("Windows NT 10.0; Win64; x64", 159))).toThrow(
      "윈도우의 인스타 연결은 아직 지원하지 않아요",
    );
  });
});
