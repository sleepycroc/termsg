import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { rejection } from "../../core/fixtures.test-support.ts";
import { ChatIds } from "./chat-ids.ts";
import { withStateDir } from "./fake-kakao.test-support.ts";

describe("chat ids", () => {
  test("resolve back to the title and its row among same-titled chats", async () => {
    await withStateDir(async (dir) => {
      const ids = await ChatIds.load(dir);
      const [, second] = await ids.assign(["엄마", "엄마"]);
      if (second === undefined) throw new Error("expected two ids");
      expect((await ChatIds.load(dir)).resolve(second)).toEqual({
        id: second,
        title: "엄마",
        occurrence: 1,
        shared: true,
      });
    });
  });

  test("skip a suffixed id that a room title already uses", async () => {
    await withStateDir(async (dir) => {
      const ids = await ChatIds.load(dir);
      const assigned: readonly string[] = await ids.assign(["엄마 (2)", "엄마", "엄마"]);
      expect(assigned).toEqual(["엄마 (2)", "엄마", "엄마 (3)"]);
    });
  });

  test("reject a corrupt id file with a typed error", async () => {
    await withStateDir(async (dir) => {
      await Bun.write(join(dir, "chat-ids.json"), "{ not json");
      expect(await rejection(ChatIds.load(dir))).toMatchObject({ kind: "unavailable" });
    });
  });
});
