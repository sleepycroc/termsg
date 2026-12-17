import { EventEmitter } from "node:events";
import type { FetchMessageObject, FetchQueryObject, ImapFlowOptions } from "imapflow";
import type { ImapClient } from "./imap-client.ts";
import { resolveAccount } from "./presets.ts";

export const ACCOUNT = resolveAccount({ address: "me@gmail.com", password: "app-password" });

export interface StoredMail {
  readonly uid: number;
  readonly source: Buffer;
  seen: boolean;
}

export interface FetchCall {
  readonly range: number[] | string;
  readonly query: FetchQueryObject;
}

export function storedMail(uid: number, text = `mail ${uid}`): StoredMail {
  const source = Buffer.from(
    `From: a@example.com\r\nMessage-ID: <${uid}@example.com>\r\n\r\n${text}`,
  );
  return { uid, source, seen: true };
}

export function networkError(message: string): Error {
  return Object.assign(new Error(message), { code: "ECONNREFUSED" });
}

export class FakeImapServer {
  readonly inbox: StoredMail[] = [];
  readonly sent: StoredMail[] = [];
  readonly clients: FakeImapClient[] = [];
  /** The options each client was created with, to check the login it sends. */
  readonly options: ImapFlowOptions[] = [];
  readonly fetches: FetchCall[] = [];
  /** Each connect takes the next failure; the client emits it as `error`, like imapflow. */
  readonly connectFailures: Error[] = [];
  mailboxes: { path: string; specialUse?: string }[] = [
    { path: "INBOX" },
    { path: "Sent", specialUse: "\\Sent" },
  ];
  uidValidity = 1n;
  logoutFailure: Error | undefined;
  /** Runs after the n-th fetch has taken its result, to change the mailbox between fetches. */
  onFetch: (count: number) => void = () => {};
  readonly #openWaiters: ((client: FakeImapClient) => void)[] = [];

  readonly createClient = (options: ImapFlowOptions): ImapClient => {
    this.options.push(options);
    const client = new FakeImapClient(this);
    this.clients.push(client);
    return client;
  };

  /** Resolves when the next client opens a mailbox; subscribe before triggering it. */
  nextOpen(): Promise<FakeImapClient> {
    return new Promise((resolve) => this.#openWaiters.push(resolve));
  }

  /** Signals on the next I/O turn, where a real server event would land, after `mailboxOpen` returns. */
  opened(client: FakeImapClient): void {
    const waiters = this.#openWaiters.splice(0);
    setImmediate(() => {
      for (const resolve of waiters) resolve(client);
    });
  }
}

export class FakeImapClient extends EventEmitter implements ImapClient {
  usable = false;
  logouts = 0;
  readonly capabilities = new Map<string, boolean | number>();
  mailbox: { uidValidity: bigint } | false = false;
  readonly #server: FakeImapServer;
  #selected: StoredMail[] = [];

  constructor(server: FakeImapServer) {
    super();
    this.#server = server;
  }

  async connect(): Promise<void> {
    const failure = this.#server.connectFailures.shift();
    if (failure !== undefined) {
      this.emit("error", failure);
      throw failure;
    }
    this.usable = true;
  }

  async logout(): Promise<void> {
    if (!this.usable)
      throw Object.assign(new Error("Connection not available"), { code: "NoConnection" });
    this.logouts += 1;
    this.close();
    if (this.#server.logoutFailure !== undefined) throw this.#server.logoutFailure;
  }

  close(): void {
    if (!this.usable) return;
    this.usable = false;
    this.emit("close");
  }

  async list() {
    return this.#server.mailboxes;
  }

  #select(path: string): void {
    this.#selected = path === "INBOX" ? this.#server.inbox : this.#server.sent;
    this.mailbox = { uidValidity: this.#server.uidValidity };
  }

  async mailboxOpen(path: string) {
    this.#select(path);
    const uidNext = Math.max(0, ...this.#selected.map((mail) => mail.uid)) + 1;
    this.#server.opened(this);
    return { uidNext };
  }

  async getMailboxLock(path: string) {
    this.#select(path);
    return { release() {} };
  }

  async search() {
    return this.#selected.map((mail) => mail.uid);
  }

  async fetchAll(range: number[] | string, query: FetchQueryObject): Promise<FetchMessageObject[]> {
    this.#server.fetches.push({ range, query });
    const matched = this.#matching(range);
    this.#server.onFetch(this.#server.fetches.length);
    return matched.map((mail) => ({
      seq: 0,
      uid: mail.uid,
      flags: new Set(mail.seen ? ["\\Seen"] : []),
      internalDate: new Date(0),
      ...(query.source === true ? { source: mail.source } : {}),
    }));
  }

  /** `N:*` matches UIDs from N up, or the newest mail when none is that new (RFC 9051). */
  #matching(range: number[] | string): StoredMail[] {
    if (typeof range !== "string") return this.#selected.filter((mail) => range.includes(mail.uid));
    const from = Number(range.split(":")[0]);
    const newer = this.#selected.filter((mail) => mail.uid >= from);
    const newest = this.#selected.at(-1);
    return newer.length > 0 || newest === undefined ? newer : [newest];
  }

  async append(): Promise<false> {
    return false;
  }
}
