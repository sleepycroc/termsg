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
  oauth: {},
  saveCredentials: async () => {},
};

describe("mail service verify", () => {
  test("fails as unsupported when the server has no Sent mailbox, and still logs out", async () => {
    const server = new FakeImapServer();
    server.mailboxes = [{ path: "INBOX" }];
    const failure = await rejection(
      createMailService({ createClient: server.createClient }).verify(context),
    );
    expect(failure).toBeInstanceOf(AdapterError);
    expect(failure).toMatchObject({ kind: "unsupported" });
    expect(server.clients[0]?.logouts).toBe(1);
  });

  test("a cancelled connect stops after IMAP: it logs out and never opens SMTP", async () => {
    const server = new FakeImapServer();
    const controller = new AbortController();
    controller.abort();
    // An SMTP attempt would fail fast against this closed local port instead of the provider.
    const credentials = { ...context.credentials, smtpHost: "127.0.0.1", smtpPort: "1" };
    const verify = createMailService({ createClient: server.createClient }).verify({
      ...context,
      credentials,
      signal: controller.signal,
    });
    expect(await rejection(verify)).toMatchObject({ name: "AbortError" });
    expect(server.clients[0]?.logouts).toBe(1);
  });

  test("a failed IMAP logout becomes a typed error", async () => {
    const server = new FakeImapServer();
    server.logoutFailure = Object.assign(new Error("reset"), { code: "ECONNRESET" });
    const failure = await rejection(
      createMailService({ createClient: server.createClient }).verify(context),
    );
    expect(failure).toBeInstanceOf(AdapterError);
    expect(failure).toMatchObject({ kind: "network" });
  });
});
