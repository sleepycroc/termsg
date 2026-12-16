import type { FetchMessageObject } from "imapflow";
import { AdapterError } from "../../core/errors.ts";
import { BY_UID, type ImapClient } from "./imap-client.ts";
import type { Mailbox, RawMail } from "./transport.ts";

const SEEN_FLAG = "\\Seen";
const STATE_QUERY = { uid: true, flags: true, internalDate: true } as const;
const SOURCE_QUERY = { uid: true, source: true } as const;
const FULL_QUERY = { ...STATE_QUERY, source: true } as const;

/** Raw sources keyed by `uidValidity:uid`, the only pair that names one mail for good. */
export type SourceCache = ReadonlyMap<string, Buffer>;

export interface MailFetch {
  readonly mailbox: Mailbox;
  readonly uids: readonly number[];
  readonly known: SourceCache;
}

export interface FetchedMails {
  readonly mails: RawMail[];
  readonly sources: SourceCache;
}

function toRaw(mailbox: Mailbox, message: FetchMessageObject, source: Buffer): RawMail {
  const date = message.internalDate;
  return {
    mailbox,
    uid: message.uid,
    seen: message.flags?.has(SEEN_FLAG) ?? false,
    receivedAt: date instanceof Date ? date : new Date(date ?? 0),
    source,
  };
}

function selectedValidity(client: ImapClient): bigint {
  if (client.mailbox === false) throw new AdapterError("unavailable", "no mailbox is selected");
  return client.mailbox.uidValidity;
}

/** Fetches flags for every UID of the selected mailbox; downloads only sources not in `known`. */
export async function fetchMails(
  client: ImapClient,
  { mailbox, uids, known }: MailFetch,
): Promise<FetchedMails> {
  if (uids.length === 0) return { mails: [], sources: new Map() };
  const validity = selectedValidity(client);
  const keyOf = (uid: number) => `${validity}:${uid}`;
  const states = await client.fetchAll([...uids], STATE_QUERY, BY_UID);
  const sources = new Map<string, Buffer>();
  for (const { uid } of states) {
    const source = known.get(keyOf(uid));
    if (source !== undefined) sources.set(keyOf(uid), source);
  }
  const missing = states.filter(({ uid }) => !sources.has(keyOf(uid))).map(({ uid }) => uid);
  if (missing.length > 0) {
    for (const { uid, source } of await client.fetchAll(missing, SOURCE_QUERY, BY_UID)) {
      if (source !== undefined) sources.set(keyOf(uid), source);
    }
  }
  const mails = states.flatMap((state) => {
    const source = sources.get(keyOf(state.uid));
    return source === undefined ? [] : [toRaw(mailbox, state, source)];
  });
  return { mails, sources };
}

/** INBOX mail with a UID above `lastUid`, oldest first. `N:*` also matches the newest mail. */
export async function fetchInboxAfter(client: ImapClient, lastUid: number): Promise<RawMail[]> {
  const found = await client.fetchAll(`${lastUid + 1}:*`, FULL_QUERY, BY_UID);
  return found
    .flatMap((message) =>
      message.uid > lastUid && message.source !== undefined
        ? [toRaw("inbox", message, message.source)]
        : [],
    )
    .toSorted((a, b) => a.uid - b.uid);
}
