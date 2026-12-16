import { afterEach, describe, expect, test } from "bun:test";
import type { AdapterError } from "../../core/errors.ts";
import { ACCOUNT, FakeImapServer, networkError, storedMail } from "./imap-fakes.test-support.ts";
import { createImapStore } from "./imap.ts";

const stops: (() => void)[] = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

function watching(server: FakeImapServer) {
  const delays: number[] = [];
  const uids: number[] = [];
  const errors: AdapterError[] = [];
  let waiting: { readonly uid: number; readonly resolve: () => void } | undefined;
  let errorSeen: () => void = () => {};
  const errored = new Promise<void>((resolve) => {
    errorSeen = resolve;
  });
  const store = createImapStore(ACCOUNT, {
    createClient: server.createClient,
    log: () => {},
    delay: async (ms) => {
      delays.push(ms);
    },
  });
  const stop = store.watchInbox(
    (mail) => {
      uids.push(mail.uid);
      if (waiting?.uid === mail.uid) waiting.resolve();
    },
    (error) => {
      errors.push(error);
      errorSeen();
    },
  );
  stops.push(stop);
  const arrival = (uid: number) =>
    new Promise<void>((resolve) => {
      waiting = { uid, resolve };
    });
  return { delays, uids, errors, errored, arrival };
}

describe("IMAP INBOX watch", () => {
  test("after a clean close it reports, reconnects and delivers gap mail once", async () => {
    const server = new FakeImapServer();
    server.inbox.push(storedMail(1));
    const opened = server.nextOpen();
    const watch = watching(server);
    const first = await opened;

    server.inbox.push(storedMail(2));
    const gap = watch.arrival(2);
    const reopened = server.nextOpen();
    first.close();
    const second = await reopened;
    await gap;
    expect(watch.errors).toMatchObject([{ kind: "network" }]);
    expect(watch.delays).toEqual([1_000]);

    server.onFetch = (count) => {
      if (count === 3) server.inbox.push(storedMail(3));
    };
    const next = watch.arrival(3);
    for (let i = 0; i < 3; i += 1) second.emit("exists");
    await next;
    expect(watch.uids).toEqual([2, 3]);
    expect(server.fetches.map((call) => call.range)).toEqual(["2:*", "3:*", "3:*", "3:*"]);
  });

  test("reconnect attempts back off up to a minute", async () => {
    const server = new FakeImapServer();
    server.connectFailures.push(...Array.from({ length: 8 }, () => networkError("down")));
    const opened = server.nextOpen();
    const watch = watching(server);
    await opened;
    expect(watch.delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
    expect(watch.errors.map((error) => error.kind)).toEqual(Array(8).fill("network"));
  });

  test("an auth error while connecting is reported once by kind and not retried", async () => {
    const server = new FakeImapServer();
    server.connectFailures.push(
      Object.assign(new Error("bad login"), { authenticationFailed: true }),
    );
    const watch = watching(server);
    await watch.errored;
    expect(watch.errors.map((error) => error.kind)).toEqual(["auth"]);
    expect(watch.delays).toEqual([]);
  });
});
