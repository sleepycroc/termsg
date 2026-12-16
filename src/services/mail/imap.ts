import {
  ImapFlow,
  type FetchMessageObject,
  type ImapFlowOptions,
  type SearchObject,
} from "imapflow";
import { AdapterError } from "../../core/errors.ts";
import { assertNever } from "../../core/types.ts";
import { connectionFailure } from "./failure.ts";
import type { MailAccount } from "./presets.ts";
import type { MailStore, Mailbox, RawMail } from "./transport.ts";

const SENT_SPECIAL_USE = "\\Sent";
const SEEN_FLAG = "\\Seen";
const GMAIL_CAPABILITY = "X-GM-EXT-1";
const FETCH_QUERY = { uid: true, flags: true, internalDate: true, source: true } as const;

interface Session {
  readonly client: ImapFlow;
  readonly sentPath: string;
}

function clientOptions({ imap, address, password }: MailAccount): ImapFlowOptions {
  const base: ImapFlowOptions = {
    host: imap.host,
    port: imap.port,
    auth: { user: address, pass: password },
    logger: false,
  };
  switch (imap.security) {
    case "tls":
      return { ...base, secure: true };
    case "starttls":
      return { ...base, secure: false, doSTARTTLS: true };
    case "loopback":
      return { ...base, secure: false, tls: { rejectUnauthorized: false } };
    default:
      return assertNever(imap.security);
  }
}

function toRaw(mailbox: Mailbox, message: FetchMessageObject): RawMail[] {
  if (message.source === undefined) return [];
  const date = message.internalDate;
  return [
    {
      mailbox,
      uid: message.uid,
      seen: message.flags?.has(SEEN_FLAG) ?? false,
      receivedAt: date instanceof Date ? date : new Date(date ?? 0),
      source: message.source,
    },
  ];
}

async function collect(
  client: ImapFlow,
  mailbox: Mailbox,
  range: number[] | string,
  byUid: boolean,
): Promise<RawMail[]> {
  const mails: RawMail[] = [];
  for await (const message of client.fetch(range, FETCH_QUERY, { uid: byUid })) {
    mails.push(...toRaw(mailbox, message));
  }
  return mails;
}

async function matching(client: ImapFlow, mailbox: Mailbox, query: SearchObject, limit?: number) {
  const uids = await client.search(query, { uid: true });
  const picked = uids === false || uids === undefined ? [] : uids.slice(-(limit ?? uids.length));
  return picked.length === 0 ? [] : collect(client, mailbox, picked, true);
}

export async function connectImap(account: MailAccount): Promise<ImapFlow> {
  const client = new ImapFlow(clientOptions(account));
  try {
    await client.connect();
  } catch (error) {
    throw connectionFailure(error);
  }
  return client;
}

async function openSession(account: MailAccount, log: (message: string) => void): Promise<Session> {
  const client = await connectImap(account);
  client.on("error", (error) => log(`mail: IMAP connection error: ${error.message}`));
  const sent = (await client.list()).find((box) => box.specialUse === SENT_SPECIAL_USE);
  if (sent === undefined) throw new AdapterError("unsupported", "the server has no \\Sent mailbox");
  return { client, sentPath: sent.path };
}

export function createImapStore(account: MailAccount, log: (message: string) => void): MailStore {
  let session: Promise<Session> | undefined;

  const connected = (): Promise<Session> => {
    session ??= openSession(account, log).catch((error: unknown) => {
      session = undefined;
      throw connectionFailure(error);
    });
    return session;
  };

  async function inMailbox<T>(mailbox: Mailbox, work: (client: ImapFlow) => Promise<T>) {
    try {
      const { client, sentPath } = await connected();
      const lock = await client.getMailboxLock(mailbox === "inbox" ? "INBOX" : sentPath);
      try {
        return await work(client);
      } finally {
        lock.release();
      }
    } catch (error) {
      throw connectionFailure(error);
    }
  }

  return {
    recent: (mailbox, limit) =>
      inMailbox(mailbox, (client) => matching(client, mailbox, { all: true }, limit)),
    async search(query) {
      const searchIn = (mailbox: Mailbox) =>
        inMailbox(mailbox, (client) =>
          matching(
            client,
            mailbox,
            client.capabilities.has(GMAIL_CAPABILITY) ? { gmraw: query } : { text: query },
          ),
        );
      return [...(await searchIn("inbox")), ...(await searchIn("sent"))];
    },
    async savesSentCopies() {
      return (await connected()).client.capabilities.has(GMAIL_CAPABILITY);
    },
    async appendSent(source) {
      const { client, sentPath } = await connected();
      try {
        await client.append(sentPath, source, [SEEN_FLAG]);
      } catch (error) {
        throw connectionFailure(error);
      }
    },
    watchInbox(listener, onError) {
      let stopped = false;
      let watcher: ImapFlow | undefined;
      const report = (error: unknown) => onError(connectionFailure(error));
      const start = async () => {
        const client = await connectImap(account);
        if (stopped) return client.logout();
        watcher = client;
        client.on("error", report);
        client.on("exists", ({ count, prevCount }) => {
          if (count <= prevCount) return;
          collect(client, "inbox", `${prevCount + 1}:*`, false).then(
            (mails) => mails.forEach(listener),
            report,
          );
        });
        await client.mailboxOpen("INBOX");
      };
      start().catch(report);
      return () => {
        stopped = true;
        watcher?.close();
      };
    },
    async close() {
      const pending = session;
      session = undefined;
      if (pending === undefined) return;
      try {
        await (await pending).client.logout();
      } catch (error) {
        if (error instanceof AdapterError) return;
        throw connectionFailure(error);
      }
    },
  };
}
