import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI_TEXTS } from "../../config/accounts-env.ts";
import { connect } from "../../config/accounts.ts";
import { readConfig } from "../../config/file.ts";
import { scriptedPrompter } from "../../config/fixtures.test-support.ts";
import { memoryStore } from "../../config/store.ts";
import { FakeImapServer } from "./imap-fakes.test-support.ts";
import {
  approveInBrowser,
  fakeTransport,
  ISSUED_REFRESH,
  mockProvider,
  type MockProvider,
} from "./oauth-fakes.test-support.ts";
import { createMailService } from "./service.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function connectMail(
  answers: readonly string[],
  prepare: (microsoft: MockProvider) => void = () => {},
) {
  const google = mockProvider();
  const microsoft = mockProvider();
  prepare(microsoft);
  const root = await mkdtemp(join(tmpdir(), "termsg-mail-login-"));
  cleanups.push(async () => {
    await google.stop();
    await microsoft.stop();
    await rm(root, { recursive: true, force: true });
  });
  const imap = new FakeImapServer();
  const smtp = fakeTransport();
  const def = createMailService({
    createClient: imap.createClient,
    createTransport: smtp.createTransport,
    endpoints: { google: google.endpoints, microsoft: microsoft.endpoints },
  });
  const store = memoryStore();
  const prompter = scriptedPrompter(answers);
  const configDir = join(root, "termsg");
  const errors: string[] = [];
  const code = await connect(def, {
    services: [def],
    store,
    configDir,
    prompter,
    out: () => {},
    err: (text) => errors.push(text),
    openUrl: approveInBrowser,
  });
  const fields = (await readConfig(configDir)).services.get("mail")?.fields;
  const questions = prompter.asked.map((ask) => ask.question);
  return { code, errors, google, microsoft, imap, smtp, store, fields, questions };
}

const HOSTS_AND_PORTS = [
  "IMAP host (optional): ",
  "IMAP port (optional): ",
  "SMTP host (optional): ",
  "SMTP port (optional): ",
];
const NO_HOSTS = ["", "", "", ""];

const lastAccessToken = (provider: MockProvider) => `access-${provider.grants.length}`;

describe("connect mail through the browser", () => {
  test("me@gmail.com logs in with Google, saves authMethod=google and the refresh token, and asks no password, host or port", async () => {
    const run = await connectMail(["me@gmail.com", "", "google-client", ""]);
    expect(run.errors).toEqual([]);
    expect(run.code).toBe(0);
    expect(run.questions).toEqual([
      "Email address: ",
      CLI_TEXTS.loginQuestion,
      "Google app Client ID: ",
      "Google app Client Secret (optional): ",
    ]);

    const authorize = run.google.authorizations[0];
    expect(authorize?.get("scope")).toBe("https://mail.google.com/");
    expect(authorize?.get("access_type")).toBe("offline");
    expect(authorize?.get("prompt")).toBe("consent");
    expect(authorize?.get("login_hint")).toBe("me@gmail.com");
    expect(authorize?.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

    const codeGrant = run.google.grants.find(
      (form) => form.get("grant_type") === "authorization_code",
    );
    expect(codeGrant?.has("client_secret")).toBe(false);
    expect(run.google.refreshes().map((form) => form.has("client_secret"))).toEqual([false]);
    expect(run.fields).toEqual({ address: "me@gmail.com", authMethod: "google" });
    expect([...run.store.entries()]).toEqual([["mail:oauthRefreshToken", ISSUED_REFRESH]]);
    const accessToken = lastAccessToken(run.google);
    expect(run.imap.options[0]?.auth).toEqual({ user: "me@gmail.com", accessToken });
    expect(run.smtp.logins).toEqual([{ kind: "xoauth2", user: "me@gmail.com", accessToken }]);
  });

  test("me@outlook.com logs in with Microsoft on localhost and saves the rotated refresh token", async () => {
    const run = await connectMail(["me@outlook.com", "browser", "ms-client"], (ms) =>
      ms.refreshAnswers.push({
        status: 200,
        body: {
          access_token: "access-rotated",
          refresh_token: "refresh-rotated",
          expires_in: 3600,
        },
      }),
    );
    expect(run.code).toBe(0);
    expect(run.questions).toEqual([
      "Email address: ",
      CLI_TEXTS.loginQuestion,
      "Microsoft app Client ID: ",
    ]);

    const authorize = run.microsoft.authorizations[0];
    expect(authorize?.get("scope")).toBe(
      "offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send",
    );
    expect(authorize?.get("redirect_uri")).toMatch(/^http:\/\/localhost:\d+\/$/);
    expect(run.microsoft.refreshes()[0]?.get("scope")).toBe(authorize?.get("scope") ?? "");

    expect(run.fields).toEqual({ address: "me@outlook.com", authMethod: "microsoft" });
    expect([...run.store.entries()]).toEqual([["mail:oauthRefreshToken", "refresh-rotated"]]);
    expect(run.imap.options[0]?.auth).toEqual({
      user: "me@outlook.com",
      accessToken: "access-rotated",
    });
  });

  test("a configured Google client secret goes to the token endpoint with the code and the refresh", async () => {
    const run = await connectMail(["me@gmail.com", "", "google-client", "google-secret"]);
    expect(run.code).toBe(0);
    const secrets = run.google.grants.map((form) => [
      form.get("grant_type"),
      form.get("client_secret"),
    ]);
    expect(secrets).toEqual([
      ["authorization_code", "google-secret"],
      ["refresh_token", "google-secret"],
    ]);
  });

  test("me@gmail.com typed by hand asks the password and the hosts as before", async () => {
    const run = await connectMail(["me@gmail.com", "manual", "app-pw", ...NO_HOSTS]);
    expect(run.code).toBe(0);
    expect(run.questions).toEqual([
      "Email address: ",
      CLI_TEXTS.loginQuestion,
      "App password (optional): ",
      ...HOSTS_AND_PORTS,
    ]);
    expect(run.fields).toEqual({ address: "me@gmail.com" });
    expect(run.google.grants).toHaveLength(0);
  });

  test("me@naver.com asks no login method and asks the password", async () => {
    const run = await connectMail(["me@naver.com", "app-pw", ...NO_HOSTS]);
    expect(run.code).toBe(0);
    expect(run.questions).toEqual([
      "Email address: ",
      "App password (optional): ",
      ...HOSTS_AND_PORTS,
    ]);
    expect(run.fields).toEqual({ address: "me@naver.com" });
    expect([...run.store.entries()]).toEqual([["mail:password", "app-pw"]]);
    expect(run.imap.options[0]?.auth).toEqual({ user: "me@naver.com", pass: "app-pw" });
    expect(run.smtp.logins).toEqual([{ kind: "password", user: "me@naver.com", pass: "app-pw" }]);
  });
});
