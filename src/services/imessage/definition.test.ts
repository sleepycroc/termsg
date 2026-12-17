import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AdapterContext } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { serviceDefinitions } from "../registry.ts";
import { imessageService } from "./definition.ts";
import { ChatDbFixture, tempDir } from "./fixtures.test-support.ts";
import { osascriptArgv, spawnRunner } from "./send.ts";

const dirs: { remove(): void }[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) dir.remove();
});

function context(dbPath: string): AdapterContext {
  return {
    credentials: { dbPath },
    stateDir: dbPath,
    log: () => undefined,
    oauth: {},
    saveCredentials: async () => {},
  };
}

describe("imessage service definition", () => {
  test("is registered and needs no credentials", () => {
    expect(serviceDefinitions).toContain(imessageService);
    expect(imessageService.credentials.every((field) => field.optional === true)).toBe(true);
  });

  test("verify reads a chat.db", async () => {
    const dir = tempDir();
    dirs.push(dir);
    new ChatDbFixture(dir.path).close();
    const account = await imessageService.verify(context(join(dir.path, "chat.db")));
    expect(account.account).toStartWith("Messages on ");
  });

  test("verify reports a missing database as unavailable", async () => {
    const dir = tempDir();
    dirs.push(dir);
    const error = await rejection(imessageService.verify(context(join(dir.path, "nope.db"))));
    expect(error).toMatchObject({ kind: "unavailable" });
  });

  test("verify reports an unreadable database as a permission error", async () => {
    const dir = tempDir();
    dirs.push(dir);
    new ChatDbFixture(dir.path).close();
    const path = join(dir.path, "chat.db");
    chmodSync(path, 0o000);
    const error = await rejection(imessageService.verify(context(path)));
    expect(error).toMatchObject({ kind: "permission" });
  });

  test("a path that cannot be stat'ed for a reason other than absence is a permission error", async () => {
    const dir = tempDir();
    dirs.push(dir);
    const file = join(dir.path, "file");
    writeFileSync(file, "");
    const error = await rejection(imessageService.verify(context(join(file, "chat.db"))));
    expect(error).toMatchObject({
      kind: "permission",
      message: expect.stringContaining("Full Disk Access"),
    });
  });

  test("verify reports a database whose query fails as a permission error", async () => {
    const dir = tempDir();
    dirs.push(dir);
    const path = join(dir.path, "chat.db");
    new Database(path, { create: true }).close();
    const error = await rejection(imessageService.verify(context(path)));
    expect(error).toMatchObject({
      kind: "permission",
      message: expect.stringContaining("Full Disk Access"),
    });
  });
});

describe.if(process.platform === "darwin")("osascript argv (darwin)", () => {
  test("values reach the script as argv items verbatim", async () => {
    const echo = ["on run argv", 'error ((item 1 of argv) & "|" & (item 2 of argv))', "end run"];
    const text = '-e "quoted" & 끝';
    const result = await spawnRunner(osascriptArgv(echo, [text, "SMS;-;+15550001111"]));
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(`${text}|SMS;-;+15550001111`);
  });
});
