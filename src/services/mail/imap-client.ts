import {
  ImapFlow,
  type AuthOptions,
  type FetchMessageObject,
  type FetchQueryObject,
  type ImapFlowOptions,
  type SearchObject,
} from "imapflow";
import { AdapterError } from "../../core/errors.ts";
import { assertNever } from "../../core/types.ts";
import { connectionFailure } from "./failure.ts";
import type { MailAccount } from "./presets.ts";

const SENT_SPECIAL_USE = "\\Sent";

export const BY_UID = { uid: true } as const;

/** The part of `ImapFlow` the mail adapter uses, so tests can connect to a fake server. */
export interface ImapClient {
  /** False once the connection is closing or closed; imapflow never reconnects a client. */
  readonly usable: boolean;
  readonly capabilities: ReadonlyMap<string, boolean | number>;
  readonly mailbox: { readonly uidValidity: bigint } | false;
  connect(): Promise<void>;
  logout(): Promise<void>;
  close(): void;
  list(): Promise<readonly { readonly path: string; readonly specialUse?: string | undefined }[]>;
  mailboxOpen(path: string): Promise<{ readonly uidNext: number }>;
  getMailboxLock(path: string): Promise<{ release(): void }>;
  search(query: SearchObject, options: typeof BY_UID): Promise<number[] | false | undefined>;
  fetchAll(
    range: number[] | string,
    query: FetchQueryObject,
    options: typeof BY_UID,
  ): Promise<FetchMessageObject[]>;
  append(path: string, content: Buffer, flags: string[]): Promise<unknown>;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close" | "exists", listener: () => void): unknown;
}

export type ClientFactory = (options: ImapFlowOptions) => ImapClient;

export const imapFlowClient: ClientFactory = (options) => new ImapFlow(options);

function clientOptions({ imap }: MailAccount, auth: AuthOptions): ImapFlowOptions {
  const base: ImapFlowOptions = { host: imap.host, port: imap.port, auth, logger: false };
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

async function connectWith(
  options: ImapFlowOptions,
  createClient: ClientFactory,
  onError: (error: Error) => void,
): Promise<ImapClient> {
  const client = createClient(options);
  client.on("error", onError);
  try {
    await client.connect();
  } catch (error) {
    throw connectionFailure(error);
  }
  return client;
}

/**
 * `onError` is attached before connecting: imapflow emits `error` while `connect()` is pending.
 * A browser-login account takes a current access token on every connect; when the server refuses
 * it, the token is renewed and the connect tried once more.
 */
export async function connectImap(
  account: MailAccount,
  createClient: ClientFactory,
  onError: (error: Error) => void,
): Promise<ImapClient> {
  const { address: user, auth } = account;
  if (auth.kind === "password") {
    return connectWith(
      clientOptions(account, { user, pass: auth.password }),
      createClient,
      onError,
    );
  }
  const accessToken = await auth.token();
  try {
    return await connectWith(clientOptions(account, { user, accessToken }), createClient, onError);
  } catch (error) {
    if (!(error instanceof AdapterError) || error.kind !== "auth") throw error;
  }
  const renewed = await auth.token(true);
  return connectWith(clientOptions(account, { user, accessToken: renewed }), createClient, onError);
}

export async function logoutImap(client: ImapClient): Promise<void> {
  try {
    await client.logout();
  } catch (error) {
    throw connectionFailure(error);
  }
}

export async function sentMailboxPath(client: ImapClient): Promise<string> {
  let mailboxes: Awaited<ReturnType<ImapClient["list"]>>;
  try {
    mailboxes = await client.list();
  } catch (error) {
    throw connectionFailure(error);
  }
  const sent = mailboxes.find((box) => box.specialUse === SENT_SPECIAL_USE);
  if (sent === undefined) {
    throw new AdapterError(
      "unsupported",
      "the mail server has no Sent mailbox (\\Sent), which termsg needs to show your own replies",
    );
  }
  return sent.path;
}
