#!/usr/bin/env bun
/**
 * Writes a small iMessage `chat.db` (two chats, a few messages) into the given directory and
 * prints its path, for PR evidence of `/연결 문자` without Full Disk Access or an account.
 * Type the printed path into the `chat.db path` field: an empty field reads the real
 * ~/Library/Messages/chat.db.
 *
 *   bun scripts/qa/imessage-fixture.ts <dir>
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { appleNanos, ChatDbFixture } from "../../src/services/imessage/fixtures.test-support.ts";

const [dir] = Bun.argv.slice(2);
if (dir === undefined || dir === "") {
  console.error("usage: bun scripts/qa/imessage-fixture.ts <dir>");
  process.exit(2);
}

await mkdir(dir, { recursive: true });
await rm(join(dir, "chat.db"), { force: true });
const db = new ChatDbFixture(dir);
db.chat("iMessage;-;+821011112222", ["+821011112222"], "QA 엄마");
db.chat("iMessage;+;chat-qa-family", ["+821033334444", "+821055556666"], "QA 가족방");
db.message({
  chat: "iMessage;-;+821011112222",
  text: "밥 먹었니",
  handle: "+821011112222",
  date: appleNanos("2026-12-17T09:00:00Z"),
  read: false,
});
db.message({
  chat: "iMessage;-;+821011112222",
  text: "응 먹었어",
  fromMe: true,
  date: appleNanos("2026-12-17T09:05:00Z"),
});
db.message({
  chat: "iMessage;+;chat-qa-family",
  text: "주말에 모여요",
  handle: "+821033334444",
  date: appleNanos("2026-12-16T20:00:00Z"),
});
db.close();
console.log(db.path);
