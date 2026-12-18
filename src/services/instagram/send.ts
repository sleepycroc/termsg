import { AdapterError } from "../../core/errors.ts";
import { assertNever, type ChatId } from "../../core/types.ts";
import type { IgParams } from "./api.ts";
import { isRecord, stringField, type IgItem, type JsonObject } from "./wire.ts";

/** A mobile-style offline threading id: milliseconds shifted left 22 bits plus 22 random bits. */
function offlineThreadingId(): string {
  const [random = 0] = crypto.getRandomValues(new Uint32Array(1));
  return ((BigInt(Date.now()) << 22n) | BigInt(random & 0x3fffff)).toString();
}

/**
 * One send's form. The idempotency token is generated here once and never reused. The mobile
 * profile adds the install's `_uuid`; the web profile has none.
 */
export function sendForm(threadId: ChatId, text: string, uuid: string | undefined): IgParams {
  const token = offlineThreadingId();
  return {
    ...(uuid === undefined ? {} : { _uuid: uuid }),
    action: "send_item",
    thread_ids: JSON.stringify([threadId]),
    text,
    client_context: token,
    mutation_token: token,
    offline_threading_id: token,
  };
}

export function sendFailure(error: unknown): unknown {
  if (!(error instanceof AdapterError)) return error;
  switch (error.kind) {
    case "network":
      return new AdapterError("uncertain", error.message, { cause: error });
    case "unavailable":
      return new AdapterError("not_sent", error.message, { cause: error });
    case "auth":
    case "permission":
    case "rate_limited":
    case "unsupported":
    case "not_sent":
    case "uncertain":
      return error;
    default:
      return assertNever(error.kind);
  }
}

export interface SentBy {
  readonly viewerPk: string;
  readonly text: string;
}

function idOf(payload: JsonObject, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "number" ? String(value) : stringField(payload, key);
}

export function sentItem(body: JsonObject, by: SentBy): IgItem {
  const payload = isRecord(body["payload"]) ? body["payload"] : {};
  const id = idOf(payload, "item_id");
  if (id === undefined) {
    throw new AdapterError(
      "uncertain",
      "Instagram accepted the send without payload.item_id; check the chat before resending",
    );
  }
  const micros = Number(idOf(payload, "timestamp"));
  const sentAt = Number.isFinite(micros) ? new Date(Math.floor(micros / 1000)) : new Date();
  return { id, userId: by.viewerPk, sentAt, text: by.text };
}
