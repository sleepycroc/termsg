import { AdapterError } from "../../core/errors.ts";
import { connectionFailure } from "./failure.ts";
import type { ImapClient } from "./imap-client.ts";
import { fetchInboxAfter } from "./imap-fetch.ts";
import type { RawMail } from "./transport.ts";

const RETRY_FIRST_MS = 1_000;
const RETRY_CAP_MS = 60_000;

/** Resolves after `ms`, or at once when `signal` aborts. */
export type Delay = (ms: number, signal: AbortSignal) => Promise<void>;

export const timerDelay: Delay = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export interface InboxSource {
  /** Connects a new client with `onError` attached before the connection opens. */
  readonly open: (onError: (error: Error) => void) => Promise<ImapClient>;
  readonly delay: Delay;
}

export interface InboxListener {
  readonly onMail: (mail: RawMail) => void;
  readonly onError: (error: AdapterError) => void;
}

/** Keeps INBOX selected for IDLE; after a drop it reconnects and delivers the mail it missed. */
export function watchInbox(
  { open, delay }: InboxSource,
  { onMail, onError }: InboxListener,
): () => void {
  const stop = new AbortController();
  let current: ImapClient | undefined;
  let lastUid: number | undefined;
  let pulling = Promise.resolve();

  const report = (error: unknown) => {
    if (!stop.signal.aborted) onError(connectionFailure(error));
  };

  const pull = (client: ImapClient) => {
    pulling = pulling
      .then(async () => {
        if (lastUid === undefined) return;
        for (const mail of await fetchInboxAfter(client, lastUid)) {
          lastUid = mail.uid;
          if (!stop.signal.aborted) onMail(mail);
        }
      })
      .catch(report);
  };

  async function attach(): Promise<void> {
    let live = false;
    const client = await open((error) => {
      if (live) report(error);
    });
    client.on("close", () => {
      if (current !== client || stop.signal.aborted) return;
      current = undefined;
      live = false;
      report(new AdapterError("network", "the IMAP connection watching INBOX closed"));
      void connect(1);
    });
    client.on("exists", () => pull(client));
    let uidNext: number;
    try {
      ({ uidNext } = await client.mailboxOpen("INBOX"));
    } catch (error) {
      client.close();
      throw error;
    }
    if (stop.signal.aborted) return client.close();
    const resumed = lastUid !== undefined;
    lastUid ??= uidNext - 1;
    current = client;
    live = true;
    if (resumed) pull(client);
  }

  async function connect(firstAttempt: number): Promise<void> {
    for (let attempt = firstAttempt; !stop.signal.aborted; attempt += 1) {
      if (attempt > 0) {
        await delay(Math.min(RETRY_CAP_MS, RETRY_FIRST_MS * 2 ** (attempt - 1)), stop.signal);
      }
      if (stop.signal.aborted) return;
      try {
        return await attach();
      } catch (error) {
        const failure = connectionFailure(error);
        report(failure);
        if (failure.kind === "auth") return;
      }
    }
  }

  void connect(0);
  return () => {
    stop.abort();
    current?.close();
    current = undefined;
  };
}
