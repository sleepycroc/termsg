import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { simpleParser, type ParsedMail } from "mailparser";
import { SMTPServer } from "smtp-server";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId } from "../../core/types.ts";
import { createMailAdapter } from "./adapter.ts";
import { ME, fakeStore, mailboxFixtures } from "./fakes.test-support.ts";
import { resolveAccount } from "./presets.ts";
import { createSmtpSender } from "./smtp.ts";

const PASSWORD = "app-password";
const FRESH_TOKEN = "access-fresh";

interface Received {
  readonly mailFrom: string;
  readonly rcptTo: readonly string[];
  readonly mail: ParsedMail;
}

const received: Received[] = [];
const server = new SMTPServer({
  logger: false,
  authMethods: ["PLAIN", "LOGIN", "XOAUTH2"],
  onAuth(auth, _session, callback) {
    if (auth.method === "XOAUTH2") {
      if (auth.username === ME && auth.accessToken === FRESH_TOKEN) callback(null, { user: ME });
      else callback(null, { data: { status: "401", schemes: "bearer", scope: "mail" } });
    } else if (auth.username === ME && auth.password === PASSWORD) callback(null, { user: ME });
    else callback(new Error("invalid credentials"));
  },
  onData(stream, session, callback) {
    simpleParser(stream).then((mail) => {
      const { mailFrom, rcptTo } = session.envelope;
      received.push({
        mailFrom: mailFrom === false ? "" : mailFrom.address,
        rcptTo: rcptTo.map((rcpt) => rcpt.address),
        mail,
      });
      callback();
    }, callback);
  },
});

let port = 0;

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address: AddressInfo | string | null = server.server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP port");
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(resolve));
});

function account(password: string) {
  return resolveAccount({
    address: ME,
    password,
    imapHost: "127.0.0.1",
    smtpHost: "127.0.0.1",
    smtpPort: String(port),
  });
}

describe("SMTP send against a local smtp-server", () => {
  test("delivers the reply with its threading headers and body", async () => {
    const store = fakeStore(await mailboxFixtures(), true).store;
    const sender = createSmtpSender(account(PASSWORD));
    const adapter = createMailAdapter({ address: ME, store, sender });

    await adapter.send(chatId("alice@example.com"), "Friday noon, see you!");
    await adapter.close();

    const last = received.at(-1);
    expect(last?.mailFrom).toBe(ME);
    expect(last?.rcptTo).toEqual(["alice@example.com"]);
    expect(last?.mail.subject).toBe("Re: 점심 확정");
    expect(last?.mail.inReplyTo).toBe("<a2@example.com>");
    expect(last?.mail.references).toEqual([
      "<a1@example.com>",
      "<m1@example.com>",
      "<a2@example.com>",
    ]);
    expect(last?.mail.text?.trim()).toBe("Friday noon, see you!");
  });

  test("a browser-login account sends with XOAUTH2, renewing a refused token once", async () => {
    const renews: boolean[] = [];
    const sender = createSmtpSender({
      ...account(PASSWORD),
      auth: {
        kind: "oauth",
        async token(renew = false) {
          renews.push(renew);
          return renew ? FRESH_TOKEN : "access-stale";
        },
      },
    });
    const before = received.length;
    await sender.send(Buffer.from("Subject: x\r\n\r\nx\r\n"), { from: ME, to: "a@example.com" });
    sender.close();
    expect(renews).toEqual([false, true]);
    expect(received).toHaveLength(before + 1);
  });

  test("a rejected login fails the send as an auth error", async () => {
    const sender = createSmtpSender(account("wrong"));
    const failure = await rejection(
      sender.send(Buffer.from("Subject: x\r\n\r\nx\r\n"), { from: ME, to: "a@example.com" }),
    );
    sender.close();
    expect(failure).toMatchObject({ kind: "auth" });
    expect(received).toHaveLength(2);
  });
});
