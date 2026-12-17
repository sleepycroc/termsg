import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterContext, Credentials } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { FakeImapServer } from "./imap-fakes.test-support.ts";
import { fakeTransport, mockProvider, type MockProvider } from "./oauth-fakes.test-support.ts";
import { createMailService } from "./service.ts";

const providers: MockProvider[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) await provider.stop();
});

function setup(credentials: Credentials) {
  const google = mockProvider();
  providers.push(google);
  const imap = new FakeImapServer();
  const smtp = fakeTransport();
  const service = createMailService({
    createClient: imap.createClient,
    createTransport: smtp.createTransport,
    endpoints: { google: google.endpoints, microsoft: google.endpoints },
  });
  const context: AdapterContext = {
    credentials,
    stateDir: "unused",
    log: () => {},
    oauth: { google: { clientId: "client-1" } },
    saveCredentials: async () => {},
  };
  return { google, imap, smtp, service, context };
}

const GMAIL_OAUTH = {
  address: "me@gmail.com",
  authMethod: "google",
  oauthRefreshToken: "refresh-1",
};

const authFailure = () =>
  Object.assign(new Error("Authentication failed"), { authenticationFailed: true });

describe("mail service with a browser login", () => {
  test("a refused access token is renewed once and the IMAP connect retried", async () => {
    const { google, imap, service, context } = setup(GMAIL_OAUTH);
    imap.connectFailures.push(authFailure());
    await service.verify(context);
    expect(google.refreshes()).toHaveLength(2);
    expect(imap.options.map((options) => options.auth)).toEqual([
      { user: "me@gmail.com", accessToken: "access-1" },
      { user: "me@gmail.com", accessToken: "access-2" },
    ]);
  });

  test("a second refusal is not retried again and stays an auth error", async () => {
    const { imap, service, context } = setup(GMAIL_OAUTH);
    imap.connectFailures.push(authFailure(), authFailure());
    expect(await rejection(service.verify(context))).toMatchObject({ kind: "auth" });
    expect(imap.clients).toHaveLength(2);
  });

  test("a refused refresh fails the verify as an auth error asking to reconnect", async () => {
    const { google, imap, service, context } = setup(GMAIL_OAUTH);
    google.refreshAnswers.push({ status: 400, body: { error: "invalid_grant" } });
    const failure = await rejection(service.verify(context));
    expect(failure).toMatchObject({ kind: "auth" });
    expect(failure instanceof Error ? failure.message : "").toContain("/연결 메일");
    expect(imap.clients).toHaveLength(0);
  });

  test("an old password config without authMethod still verifies and connects with its password", async () => {
    const credentials = { address: "me@gmail.com", password: "app-password" };
    const { google, imap, smtp, service, context } = setup(credentials);
    expect(await service.verify(context)).toEqual({ account: "me@gmail.com" });
    const adapter = service.create(context);
    await adapter.listChats();
    await adapter.close();
    const login = { user: "me@gmail.com", pass: "app-password" };
    expect(imap.options.map((options) => options.auth)).toEqual([login, login]);
    expect(smtp.logins).toEqual([{ kind: "password", ...login }]);
    expect(google.grants).toHaveLength(0);
  });
});
