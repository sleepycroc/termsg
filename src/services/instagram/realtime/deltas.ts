import { isRecord, type JsonObject } from "../wire.ts";
import { bytesField, readMessage, stringField, varintField } from "./protobuf.ts";

/** `LSResponse` field 2 holds the operations; each is a oneof keyed by its field number. */
const RESPONSE_OPERATIONS = 2;
const OP = { subscribe: 1, resnapshot: 2, delta: 3, noop: 4, failure: 5 } as const;
const NEW_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  "SlideUQPPNewMessage",
  "SlideUQPPNewRavenMessage",
  "SlideUQPPNewGenieMessage",
]);

export interface LiveMessage {
  readonly threadKey: string;
  readonly messageId: string;
  readonly senderId: string;
  readonly sentAt: Date;
  readonly text: string;
}

export type Operation =
  | { readonly kind: "subscribed" }
  | { readonly kind: "resnapshot" | "failure"; readonly reason: string }
  | {
      readonly kind: "delta";
      readonly messages: readonly LiveMessage[];
      /** The highest `uq_seq_id` in the delta, the cursor for the next connect. */
      readonly seqId?: bigint;
    };

export class DeltaError extends Error {
  override readonly name = "DeltaError";
}

const digits = (value: unknown): string | undefined =>
  typeof value === "string" && /^\d+$/.test(value)
    ? value
    : typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : undefined;

function newMessage(entry: JsonObject): LiveMessage | undefined {
  const typename = entry["__typename"];
  const message = entry["message"];
  if (typeof typename !== "string" || !NEW_MESSAGE_TYPES.has(typename) || !isRecord(message)) {
    return undefined;
  }
  const threadKey = digits(message["thread_fbid"]) ?? digits(entry["thread_fbid"]);
  const senderId = digits(message["sender_fbid"]);
  const sentMs = digits(message["timestamp_ms"]);
  const messageId = message["message_id"];
  if (threadKey === undefined || senderId === undefined || sentMs === undefined) return undefined;
  if (typeof messageId !== "string" || messageId === "") return undefined;
  const text = message["text_body"];
  return {
    threadKey,
    messageId,
    senderId,
    sentAt: new Date(Number(sentMs)),
    text: typeof text === "string" && text !== "" ? text : "[지원하지 않는 메시지]",
  };
}

function parseDelta(json: string): Operation {
  let wrappers: unknown;
  try {
    wrappers = JSON.parse(json);
  } catch (error) {
    throw new DeltaError("a mailbox delta is not JSON", { cause: error });
  }
  const entries = (Array.isArray(wrappers) ? wrappers : []).flatMap((wrapper): JsonObject[] => {
    const data = isRecord(wrapper) && isRecord(wrapper["data"]) ? wrapper["data"] : {};
    return ["slide_delta_processor", "mi_realtime_messaging_payloads"].flatMap((key) => {
      const list = data[key];
      return Array.isArray(list) ? list.filter(isRecord) : [];
    });
  });
  const seqIds = entries.flatMap((entry) => {
    const seq = digits(entry["uq_seq_id"]);
    return seq === undefined ? [] : [BigInt(seq)];
  });
  const messages = entries.flatMap((entry) => newMessage(entry) ?? []);
  const highest = seqIds.reduce<bigint | undefined>(
    (max, seq) => (max === undefined || seq > max ? seq : max),
    undefined,
  );
  return highest === undefined
    ? { kind: "delta", messages }
    : { kind: "delta", messages, seqId: highest };
}

function parseOperation(bytes: Uint8Array): Operation | undefined {
  const fields = readMessage(bytes);
  if (fields.has(OP.subscribe)) return { kind: "subscribed" };
  const [resnapshot] = bytesField(fields, OP.resnapshot);
  if (resnapshot !== undefined) {
    const inner = readMessage(resnapshot);
    return {
      kind: "resnapshot",
      reason: `${stringField(inner, 2) ?? ""} (${varintField(inner, 3) ?? "?"})`,
    };
  }
  const [delta] = bytesField(fields, OP.delta);
  if (delta !== undefined) return parseDelta(stringField(readMessage(delta), 2) ?? "[]");
  const [failure] = bytesField(fields, OP.failure);
  if (failure !== undefined)
    return { kind: "failure", reason: stringField(readMessage(failure), 2) ?? "" };
  return undefined;
}

/** The operations in one data frame: JSON whose `payload` is a base64 `LSResponse`. */
export function parseFrame(payload: string): readonly Operation[] {
  let envelope: unknown;
  try {
    envelope = JSON.parse(payload);
  } catch (error) {
    throw new DeltaError("a data frame is not JSON", { cause: error });
  }
  const body = isRecord(envelope) ? envelope["payload"] : undefined;
  if (typeof body !== "string") throw new DeltaError("a data frame has no payload");
  const response = readMessage(Uint8Array.fromBase64(body));
  return bytesField(response, RESPONSE_OPERATIONS).flatMap((op) => parseOperation(op) ?? []);
}
