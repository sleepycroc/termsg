import { join } from "node:path";
import { createImessageAdapter } from "./adapter.ts";
import { ChatDb } from "./chatdb.ts";
import { loadContacts } from "./contacts.ts";
import {
  ChatDbFixture,
  appleNanos,
  attributedBody,
  contactsDb,
  tempDir,
} from "./fixtures.test-support.ts";
import type { Runner } from "./send.ts";

export const MOM = "iMessage;-;+821012345678";
export const SMS = "SMS;-;+15550001111";
export const ANY = "any;-;jane@example.com";
export const GROUP = "iMessage;+;chat123456";
export const NAMED_GROUP = "iMessage;+;chat777";

export const cleanup: (() => void)[] = [];

export function runCleanup(): void {
  for (const fn of cleanup.splice(0).toReversed()) fn();
}

export function setup(run: Runner = async () => ({ exitCode: 0, stderr: "" })) {
  const dir = tempDir();
  const fixture = new ChatDbFixture(dir.path);
  const contactsPath = join(dir.path, "contacts.abcddb");
  contactsDb(contactsPath, [
    { first: "엄마", phones: ["010-1234-5678"] },
    { first: "Jane", last: "Doe", emails: ["jane@example.com"] },
  ]);
  fixture.chat(MOM, ["+821012345678"]);
  fixture.chat(SMS, ["+15550001111"]);
  fixture.chat(ANY, ["jane@example.com"]);
  fixture.chat(GROUP, ["+821012345678", "jane@example.com"]);
  fixture.chat(NAMED_GROUP, ["+15550001111"], "가족");
  fixture.message({
    chat: MOM,
    handle: "+821012345678",
    text: "오늘 늦어?",
    date: appleNanos("2026-12-16T09:00:00Z"),
  });
  fixture.message({
    chat: MOM,
    fromMe: true,
    text: "응 조금",
    date: appleNanos("2026-12-16T09:01:00Z"),
  });
  fixture.message({
    chat: MOM,
    handle: "+821012345678",
    body: attributedBody("밥 먹었니"),
    read: false,
    date: appleNanos("2026-12-16T09:05:00Z"),
  });
  fixture.message({
    chat: SMS,
    handle: "+15550001111",
    text: "Your code is 1234",
    date: 787_000_000,
  });
  fixture.message({
    chat: ANY,
    handle: "jane@example.com",
    text: "lunch?",
    read: false,
    date: appleNanos("2026-12-16T08:00:00Z"),
  });
  fixture.message({
    chat: GROUP,
    handle: "jane@example.com",
    text: "회의 시작",
    date: appleNanos("2026-12-16T07:00:00Z"),
  });
  fixture.message({
    chat: NAMED_GROUP,
    handle: "+15550001111",
    text: "주말에 봐",
    date: appleNanos("2026-12-15T07:00:00Z"),
  });

  let ticks: (() => void) | undefined;
  let stops = 0;
  const adapter = createImessageAdapter({
    db: new ChatDb(fixture.path),
    contacts: loadContacts([contactsPath], () => undefined),
    run,
    ticker: (tick) => {
      ticks = tick;
      return () => {
        stops += 1;
      };
    },
  });
  cleanup.push(
    () => dir.remove(),
    () => fixture.close(),
    () => void adapter.close(),
  );
  const tick = () => {
    if (ticks === undefined) throw new Error("ticker not started");
    ticks();
  };
  return { adapter, fixture, tick, stops: () => stops };
}
