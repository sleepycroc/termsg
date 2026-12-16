import { AdapterError } from "../../core/errors.ts";

type JsonObject = Readonly<Record<string, unknown>>;

export interface DiscordUser {
  readonly id: string;
  readonly username: string;
  readonly globalName: string | undefined;
}

export interface DiscordChannel {
  readonly id: string;
  readonly type: number;
  readonly name: string | undefined;
  readonly recipients: readonly DiscordUser[];
  readonly lastMessageId: string | undefined;
  readonly position: number;
}

export interface DiscordGuild {
  readonly id: string;
  readonly name: string;
}

export interface DiscordMessage {
  readonly id: string;
  readonly channelId: string;
  readonly author: DiscordUser;
  readonly content: string;
  readonly timestamp: Date;
}

export interface GatewayFrame {
  readonly op: number;
  readonly d: unknown;
  readonly s: number | undefined;
  readonly t: string | undefined;
}

export interface ReadyEvent {
  readonly sessionId: string;
  readonly resumeGatewayUrl: string;
  readonly user: DiscordUser;
}

function malformed(what: string): AdapterError {
  return new AdapterError("unavailable", `unexpected Discord payload: ${what}`);
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function object(value: unknown, what: string): JsonObject {
  if (!isObject(value)) throw malformed(`${what} is not an object`);
  return value;
}

function text(o: JsonObject, key: string, what: string): string {
  const value = o[key];
  if (typeof value !== "string") throw malformed(`${what}.${key} is not a string`);
  return value;
}

function optionalText(o: JsonObject, key: string, what: string): string | undefined {
  const value = o[key];
  return value === undefined || value === null ? undefined : text(o, key, what);
}

function integer(o: JsonObject, key: string, what: string): number {
  const value = o[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw malformed(`${what}.${key} is not a number`);
  }
  return value;
}

export function list<T>(value: unknown, what: string, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw malformed(`${what} is not a list`);
  return value.map(parse);
}

export function parseUser(value: unknown): DiscordUser {
  const o = object(value, "user");
  return {
    id: text(o, "id", "user"),
    username: text(o, "username", "user"),
    globalName: optionalText(o, "global_name", "user"),
  };
}

export function parseChannel(value: unknown): DiscordChannel {
  const o = object(value, "channel");
  const recipients = o["recipients"];
  return {
    id: text(o, "id", "channel"),
    type: integer(o, "type", "channel"),
    name: optionalText(o, "name", "channel"),
    recipients: recipients === undefined ? [] : list(recipients, "channel.recipients", parseUser),
    lastMessageId: optionalText(o, "last_message_id", "channel"),
    position: typeof o["position"] === "number" ? o["position"] : 0,
  };
}

export function parseGuild(value: unknown): DiscordGuild {
  const o = object(value, "guild");
  return { id: text(o, "id", "guild"), name: text(o, "name", "guild") };
}

export function parseMessage(value: unknown): DiscordMessage {
  const o = object(value, "message");
  const timestamp = new Date(text(o, "timestamp", "message"));
  if (Number.isNaN(timestamp.getTime())) throw malformed("message.timestamp is not a date");
  return {
    id: text(o, "id", "message"),
    channelId: text(o, "channel_id", "message"),
    author: parseUser(o["author"]),
    content: text(o, "content", "message"),
    timestamp,
  };
}

/** Search results are lists of message groups; the first message of each group is the hit. */
export function parseSearchHits(value: unknown): DiscordMessage[] {
  const groups = list(object(value, "search result")["messages"], "search.messages", (group) =>
    list(group, "search group", parseMessage),
  );
  return groups.flatMap((group) => group.slice(0, 1));
}

export function parseGatewayUrl(value: unknown): string {
  return text(object(value, "gateway"), "url", "gateway");
}

export function parseFrame(raw: string): GatewayFrame {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new AdapterError("unavailable", "the Discord gateway sent invalid JSON", {
      cause: error,
    });
  }
  const o = object(parsed, "gateway frame");
  const s = o["s"];
  return {
    op: integer(o, "op", "gateway frame"),
    d: o["d"],
    s: typeof s === "number" ? s : undefined,
    t: optionalText(o, "t", "gateway frame"),
  };
}

export function parseHeartbeatInterval(d: unknown): number {
  return integer(object(d, "hello"), "heartbeat_interval", "hello");
}

export function parseReady(d: unknown): ReadyEvent {
  const o = object(d, "ready");
  return {
    sessionId: text(o, "session_id", "ready"),
    resumeGatewayUrl: text(o, "resume_gateway_url", "ready"),
    user: parseUser(o["user"]),
  };
}
