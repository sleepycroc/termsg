import type { SearchObject } from "imapflow";
import { connectionFailure } from "./failure.ts";
import {
  BY_UID,
  connectImap,
  logoutImap,
  sentMailboxPath,
  type ClientFactory,
  type ImapClient,
} from "./imap-client.ts";
import { fetchMails, type FetchedMails, type SourceCache } from "./imap-fetch.ts";
import { watchInbox, type Delay } from "./imap-watch.ts";
import type { MailAccount } from "./presets.ts";
import type { MailStore, Mailbox } from "./transport.ts";

const SEEN_FLAG = "\\Seen";
const GMAIL_CAPABILITY = "X-GM-EXT-1";

export interface ImapDeps {
  readonly createClient: ClientFactory;
  readonly log: (message: string) => void;
  readonly delay: Delay;
}

interface Session {
  readonly client: ImapClient;
  readonly sentPath: string;
}

export function createImapStore(account: MailAccount, deps: ImapDeps): MailStore {
  let session: Promise<Session> | undefined;
  const sources = new Map<Mailbox, SourceCache>();
  const connect = (onError: (error: Error) => void) =>
    connectImap(account, deps.createClient, onError);

  function open(): Promise<Session> {
    const opening = (async () => {
      const client = await connect((error) =>
        deps.log(`mail: IMAP connection error: ${error.message}`),
      );
      client.on("close", () => {
        if (session === opening) session = undefined;
      });
      try {
        return { client, sentPath: await sentMailboxPath(client) };
      } catch (error) {
        client.close();
        throw error;
      }
    })();
    session = opening;
    opening.catch(() => {
      if (session === opening) session = undefined;
    });
    return opening;
  }

  async function connected(): Promise<Session> {
    const current = await (session ?? open());
    return current.client.usable ? current : open();
  }

  async function inMailbox<T>(mailbox: Mailbox, work: (client: ImapClient) => Promise<T>) {
    const { client, sentPath } = await connected();
    try {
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

  const matching = (mailbox: Mailbox, query: SearchObject, limit?: number) =>
    inMailbox(mailbox, async (client): Promise<FetchedMails> => {
      const uids = await client.search(query, BY_UID);
      const picked =
        uids === false || uids === undefined ? [] : uids.slice(-(limit ?? uids.length));
      return fetchMails(client, {
        mailbox,
        uids: picked,
        known: sources.get(mailbox) ?? new Map(),
      });
    });

  return {
    async recent(mailbox, limit) {
      const fetched = await matching(mailbox, { all: true }, limit);
      sources.set(mailbox, fetched.sources);
      return fetched.mails;
    },
    async search(query) {
      const searchIn = async (mailbox: Mailbox) => {
        const { client } = await connected();
        const gmail = client.capabilities.has(GMAIL_CAPABILITY);
        return (await matching(mailbox, gmail ? { gmraw: query } : { text: query })).mails;
      };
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
    watchInbox: (onMail, onError) =>
      watchInbox({ open: connect, delay: deps.delay }, { onMail, onError }),
    async close() {
      const pending = session;
      session = undefined;
      if (pending === undefined) return;
      let opened: Session;
      try {
        opened = await pending;
      } catch {
        // The call that started this connection already received the failure.
        return;
      }
      await logoutImap(opened.client);
    },
  };
}
