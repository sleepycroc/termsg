import { describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { resolveAccount, type Endpoint } from "./presets.ts";

const PRESET_CASES: readonly (readonly [string, string, Endpoint])[] = [
  ["Me@Gmail.com", "imap.gmail.com", { host: "smtp.gmail.com", port: 465, security: "tls" }],
  ["me@naver.com", "imap.naver.com", { host: "smtp.naver.com", port: 465, security: "tls" }],
  ["me@daum.net", "imap.daum.net", { host: "smtp.daum.net", port: 465, security: "tls" }],
  ["me@kakao.com", "imap.kakao.com", { host: "smtp.kakao.com", port: 465, security: "tls" }],
  [
    "me@hotmail.com",
    "outlook.office365.com",
    { host: "smtp-mail.outlook.com", port: 587, security: "starttls" },
  ],
  [
    "me@icloud.com",
    "imap.mail.me.com",
    { host: "smtp.mail.me.com", port: 587, security: "starttls" },
  ],
];

describe("resolveAccount", () => {
  test.each(PRESET_CASES)("picks the preset for %s", (address, imapHost, smtp) => {
    const account = resolveAccount({ address, password: "app-pw" });
    expect(account.address).toBe(address.toLowerCase());
    expect(account.imap).toEqual({ host: imapHost, port: 993, security: "tls" });
    expect(account.smtp).toEqual(smtp);
  });

  test("explicit hosts and ports win over the preset", () => {
    const account = resolveAccount({
      address: "me@gmail.com",
      password: "pw",
      imapHost: "mail.corp.example",
      imapPort: "143",
      smtpHost: "127.0.0.1",
      smtpPort: "2525",
    });
    expect(account.imap).toEqual({ host: "mail.corp.example", port: 143, security: "starttls" });
    expect(account.smtp).toEqual({ host: "127.0.0.1", port: 2525, security: "loopback" });
  });

  test("an unknown domain needs explicit hosts", async () => {
    const failure = await rejection(
      Promise.try(() => resolveAccount({ address: "me@corp.example", password: "pw" })),
    );
    expect(failure).toMatchObject({ kind: "unsupported" });
  });

  test("a bad port is an auth-form error", async () => {
    const failure = await rejection(
      Promise.try(() =>
        resolveAccount({ address: "me@gmail.com", password: "pw", smtpPort: "smtp" }),
      ),
    );
    expect(failure).toMatchObject({ kind: "auth" });
  });
});
