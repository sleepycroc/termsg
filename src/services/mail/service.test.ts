import { describe, expect, test } from "bun:test";
import type { AdapterContext } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { FakeImapServer } from "./imap-fakes.test-support.ts";
import { createMailService } from "./service.ts";

const context: AdapterContext = {
  credentials: { address: "me@gmail.com", password: "app-password" },
  stateDir: "unused",
  log: () => {},
};

describe("mail service verify", () => {
  test("fails as unsupported when the server has no Sent mailbox, and still logs out", async () => {
    const server = new FakeImapServer();
    server.mailboxes = [{ path: "INBOX" }];
    const failure = await rejection(createMailService(server.createClient).verify(context));
    expect(failure).toBeInstanceOf(AdapterError);
    expect(failure).toMatchObject({ kind: "unsupported" });
    expect(server.clients[0]?.logouts).toBe(1);
  });

  test("a failed IMAP logout becomes a typed error", async () => {
    const server = new FakeImapServer();
    server.logoutFailure = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    const failure = await rejection(createMailService(server.createClient).verify(context));
    expect(failure).toBeInstanceOf(AdapterError);
    expect(failure).toMatchObject({ kind: "network" });
  });
});
