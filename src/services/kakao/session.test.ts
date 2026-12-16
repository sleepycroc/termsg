import { describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { FakeKakao, withStateDir } from "./fake-kakao.test-support.ts";
import { KakaoSession } from "./session.ts";

describe("connecting to KakaoTalk", () => {
  test("is unavailable while the screen is locked, before touching any window", async () => {
    const kakao = new FakeKakao();
    kakao.world.locked = true;
    await withStateDir(async (dir) => {
      const error = await rejection(new KakaoSession(kakao.deps(dir)).connect());
      expect(error).toMatchObject({ kind: "unavailable" });
    });
  });

  test("connects once KakaoTalk answers", async () => {
    const kakao = new FakeKakao();
    await withStateDir(async (dir) => {
      expect(await new KakaoSession(kakao.deps(dir)).connect()).toEqual({
        pid: 4242,
        app: kakao.app,
      });
    });
  });
});
