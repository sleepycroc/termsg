import { AdapterError } from "../../../core/errors.ts";
import { child, idField, isRecord } from "../wire.ts";
import type { GraphqlClient } from "../web/graphql.ts";
import { INBOX_QUERY, inboxVariables } from "../web/protocol.ts";
import { MAILBOX, slideInbox } from "../web/slide-wire.ts";

export interface Mailbox {
  /** The mailbox's current sequence id, which the socket subscribes from. */
  readonly seqId: bigint;
  /** The first thread's `viewer.interop_messaging_user_fbid`, for a page without the viewer. */
  readonly viewerFbid: string | undefined;
}

/** Asked once per (re)connect that has no newer sequence id from the socket itself. */
export async function fetchMailbox(graphql: GraphqlClient): Promise<Mailbox> {
  const data = await graphql.run(
    INBOX_QUERY,
    (page) => inboxVariables(page.deviceId),
    (answer) => isRecord(answer[MAILBOX]),
  );
  const seq = idField(child(data, MAILBOX), "iris_inactive_subscription_uq_seq_id");
  if (seq === undefined) {
    throw new AdapterError("unavailable", "the Instagram mailbox query had no sequence id");
  }
  const { threads } = slideInbox(data, new Map());
  const viewerFbid = threads.find((thread) => thread.viewer?.fbid !== undefined)?.viewer?.fbid;
  return { seqId: BigInt(seq), viewerFbid };
}
