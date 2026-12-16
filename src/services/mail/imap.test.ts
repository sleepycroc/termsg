import { describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { ACCOUNT, FakeImapServer, storedMail } from "./imap-fakes.test-support.ts";
import { createImapStore } from "./imap.ts";

function setup() {
  const server = new FakeImapServer();
  server.inbox.push(storedMail(1), storedMail(2));
  const logs: string[] = [];
  const store = createImapStore(ACCOUNT, {
    createClient: server.createClient,
    log: (message) => logs.push(message),
    delay: async () => {},
  });
  return { server, store, logs };
}

const sourceDownloads = (server: FakeImapServer) =>
  server.fetches.filter((call) => call.query.source === true).map((call) => call.range);

describe("IMAP store session", () => {
  test("after the server closes the connection, the next call opens a new one", async () => {
    const { server, store } = setup();
    await store.recent("inbox", 10);
    server.clients[0]?.close();
    expect((await store.recent("inbox", 10)).map((mail) => mail.uid)).toEqual([1, 2]);
    expect(server.clients.map((client) => client.usable)).toEqual([false, true]);
  });

  test("a connection that stopped being usable is replaced", async () => {
    const { server, store } = setup();
    await store.recent("inbox", 10);
    const first = server.clients[0];
    if (first === undefined) throw new Error("expected a connection");
    first.usable = false;
    await store.recent("inbox", 10);
    expect(server.clients).toHaveLength(2);
  });

  test("closing the store after the server dropped the connection does not use it", async () => {
    const { server, store } = setup();
    await store.recent("inbox", 10);
    server.clients[0]?.close();
    await store.close();
    expect(server.clients[0]?.logouts).toBe(0);
  });

  test("an error emitted while connecting is handled and keeps its kind", async () => {
    const { server, store, logs } = setup();
    server.connectFailures.push(
      Object.assign(new Error("bad login"), { authenticationFailed: true }),
    );
    expect(await rejection(store.recent("inbox", 10))).toMatchObject({ kind: "auth" });
    expect(logs).toEqual(["mail: IMAP connection error: bad login"]);
  });
});

describe("IMAP store fetching", () => {
  test("a repeated scan downloads only new sources but refreshes flags", async () => {
    const { server, store } = setup();
    await store.recent("inbox", 400);
    const [first] = server.inbox;
    if (first === undefined) throw new Error("expected mail");
    first.seen = false;
    server.inbox.push(storedMail(3));
    const mails = await store.recent("inbox", 400);
    expect(mails.map((mail) => [mail.uid, mail.seen])).toEqual([
      [1, false],
      [2, true],
      [3, true],
    ]);
    expect(sourceDownloads(server)).toEqual([[1, 2], [3]]);
  });

  test("a new UIDVALIDITY downloads every source again", async () => {
    const { server, store } = setup();
    await store.recent("inbox", 400);
    server.uidValidity = 2n;
    await store.recent("inbox", 400);
    expect(sourceDownloads(server)).toEqual([
      [1, 2],
      [1, 2],
    ]);
  });
});
