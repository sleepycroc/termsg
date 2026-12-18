import { AdapterError } from "../../../core/errors.ts";
import { child, idField, isRecord } from "../wire.ts";
import type { GraphqlClient } from "../web/graphql.ts";
import { INBOX_QUERY, inboxVariables } from "../web/protocol.ts";
import { MAILBOX } from "../web/slide-wire.ts";

/**
 * The mailbox's current sequence id, which the socket subscribes from. Asked once per (re)connect
 * that has no newer id from the socket itself.
 */
export async function fetchSeqId(graphql: GraphqlClient): Promise<bigint> {
  const data = await graphql.run(
    INBOX_QUERY,
    (page) => inboxVariables(page.deviceId),
    (answer) => isRecord(answer[MAILBOX]),
  );
  const seq = idField(child(data, MAILBOX), "iris_inactive_subscription_uq_seq_id");
  if (seq === undefined) {
    throw new AdapterError("unavailable", "the Instagram mailbox query had no sequence id");
  }
  return BigInt(seq);
}
