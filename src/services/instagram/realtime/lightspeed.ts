import { isRecord } from "../wire.ts";

/**
 * A data frame's update is a small program (`step`) of nested arrays whose first element is an
 * opcode. termsg reads only the calls that write a message row; everything else is skipped.
 */
const OP = { store: 3, load: 2, call: 5, undefined: 9, int64: 19 } as const;
const MESSAGE_CALLS: ReadonlySet<string> = new Set([
  "insertMessage",
  "upsertMessage",
  "deleteThenInsertMessage",
]);
const ARG = { text: 0, threadKey: 3, timestampMs: 5, messageId: 8, senderId: 10 } as const;

export interface LiveMessage {
  readonly threadKey: string;
  readonly messageId: string;
  readonly senderId: string;
  readonly sentAt: Date;
  readonly text: string;
}

export interface LiveUpdate {
  /** Set when the update answers a request this client sent. */
  readonly requestId?: number;
  readonly messages: readonly LiveMessage[];
}

type Value = string | number | boolean | null | undefined;

function program(steps: unknown): {
  readonly calls: unknown[][];
  readonly stored: Map<number, unknown>;
} {
  const calls: unknown[][] = [];
  const stored = new Map<number, unknown>();
  const walk = (node: unknown): void => {
    if (!Array.isArray(node)) return;
    const [op, ...rest] = node;
    if (op === OP.store && typeof rest[0] === "number") stored.set(rest[0], rest[1]);
    if (op === OP.call && typeof rest[0] === "string") calls.push(rest);
    for (const child of rest) walk(child);
  };
  walk(steps);
  return { calls, stored };
}

function valueOf(arg: unknown, stored: ReadonlyMap<number, unknown>, depth = 0): Value {
  if (!Array.isArray(arg)) {
    return typeof arg === "string" ||
      typeof arg === "number" ||
      typeof arg === "boolean" ||
      arg === null
      ? arg
      : undefined;
  }
  const [op, first] = arg;
  if (op === OP.int64 && typeof first === "string") return first;
  if (op === OP.load && typeof first === "number" && depth < 8) {
    return valueOf(stored.get(first), stored, depth + 1);
  }
  return undefined;
}

const idText = (value: Value): string | undefined =>
  typeof value === "string" && /^\d+$/.test(value)
    ? value
    : typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : undefined;

function toMessage(
  args: readonly unknown[],
  stored: ReadonlyMap<number, unknown>,
): LiveMessage | undefined {
  const at = (index: number): Value => valueOf(args[index], stored);
  const threadKey = idText(at(ARG.threadKey));
  const senderId = idText(at(ARG.senderId));
  const messageId = at(ARG.messageId);
  const timestamp = idText(at(ARG.timestampMs));
  if (threadKey === undefined || senderId === undefined || timestamp === undefined)
    return undefined;
  if (typeof messageId !== "string" || messageId === "") return undefined;
  const text = at(ARG.text);
  return {
    threadKey,
    messageId,
    senderId,
    sentAt: new Date(Number(timestamp)),
    text: typeof text === "string" && text !== "" ? text : "[지원하지 않는 메시지]",
  };
}

/** The new messages in one data frame payload; `undefined` when it is not an update at all. */
export function parseUpdate(payload: string): LiveUpdate | undefined {
  let outer: unknown;
  try {
    outer = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (!isRecord(outer) || typeof outer["payload"] !== "string") return undefined;
  let inner: unknown;
  try {
    inner = JSON.parse(outer["payload"]);
  } catch {
    return undefined;
  }
  if (!isRecord(inner)) return undefined;
  const { calls, stored } = program(inner["step"]);
  const messages = calls.flatMap(([name, ...args]) =>
    typeof name === "string" && MESSAGE_CALLS.has(name) ? (toMessage(args, stored) ?? []) : [],
  );
  const requestId = outer["request_id"];
  return typeof requestId === "number" ? { requestId, messages } : { messages };
}
