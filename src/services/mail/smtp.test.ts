import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { AddressInfo } from "node:net";
import { simpleParser, type ParsedMail } from "mailparser";
import { SMTPServer } from "smtp-server";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId } from "../../core/types.ts";
import { createMailAdapter } from "./adapter.ts";
import { ME, fakeStore, mailboxFixtures } from "./fakes.test-support.ts";
import { resolveAccount } from "./presets.ts";
import { createSmtpSender } from "./smtp.ts";
import { oauthTokens, REFRESH_EARLY_MS } from "./tokens.ts";

const PASSWORD = "app-password";
const FRESH_TOKEN = "access-fresh";
const HOUR_MS = 3_600_000;
const MAIL = Buffer.from("Subject: x\r\n\r\nx\r\n");

/** The one access token the server accepts, as a provider refuses an expired one. */
let acceptedToken = FRESH_TOKEN;
const xoauthLogins: string[] = [];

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
      xoauthLogins.push(auth.accessToken ?? "");
      if (auth.username === ME && auth.accessToken === acceptedToken) callback(null, { user: ME });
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
        refreshAt: () => Date.now() + 3_600_000,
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

  test("a send after the token's refresh window logs in with a new token, not the old one", async () => {
    const start = Date.now();
    let issued = 0;
    const tokens = oauthTokens({
      tokenUrl: "http://127.0.0.1:1/token",
      client: { clientId: "client-1" },
      scope: undefined,
      refreshToken: "refresh-1",
      fetch: async () => {
        issued += 1;
        acceptedToken = `access-${issued}`;
        return Response.json({ access_token: acceptedToken, expires_in: HOUR_MS / 1000 });
      },
      now: () => Date.now(),
      save: async () => {},
    });
    const sender = createSmtpSender({ ...account(PASSWORD), auth: tokens });
    const before = xoauthLogins.length;
    try {
      await sender.send(MAIL, { from: ME, to: "a@example.com" });
      setSystemTime(new Date(start + HOUR_MS - REFRESH_EARLY_MS + 1_000));
      await sender.send(MAIL, { from: ME, to: "a@example.com" });
    } finally {
      setSystemTime();
      acceptedToken = FRESH_TOKEN;
      sender.close();
    }
    expect(xoauthLogins.slice(before)).toEqual(["access-1", "access-2"]);
  });

  test("a rejected login fails the send as an auth error", async () => {
    const sender = createSmtpSender(account("wrong"));
    const before = received.length;
    const failure = await rejection(sender.send(MAIL, { from: ME, to: "a@example.com" }));
    sender.close();
    expect(failure).toMatchObject({ kind: "auth" });
    expect(received).toHaveLength(before);
  });
});
