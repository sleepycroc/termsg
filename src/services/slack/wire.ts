export type JsonObject = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function records(value: unknown): readonly JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export interface SlackConversation {
  readonly id: string;
  readonly name?: string;
  readonly kind: "channel" | "im" | "mpim";
  readonly isMember: boolean;
  readonly user?: string;
}

export interface SlackMessage {
  readonly ts: string;
  readonly text: string;
  readonly user?: string;
  readonly username?: string;
  readonly subtype?: string;
  /** Set on search matches and realtime events. */
  readonly channel?: string;
}

function conversationKind(raw: JsonObject): SlackConversation["kind"] {
  if (raw["is_im"] === true) return "im";
  if (raw["is_mpim"] === true) return "mpim";
  return "channel";
}

export function parseConversation(raw: JsonObject): SlackConversation | undefined {
  const id = text(raw["id"]);
  if (id === undefined) return undefined;
  const name = text(raw["name"]);
  const user = text(raw["user"]);
  return {
    id,
    kind: conversationKind(raw),
    isMember: raw["is_member"] === true,
    ...(name === undefined ? {} : { name }),
    ...(user === undefined ? {} : { user }),
  };
}

export function parseMessage(raw: JsonObject): SlackMessage | undefined {
  const ts = text(raw["ts"]);
  if (ts === undefined) return undefined;
  const user = text(raw["user"]);
  const username = text(raw["username"]);
  const subtype = text(raw["subtype"]);
  const channel = text(isRecord(raw["channel"]) ? raw["channel"]["id"] : raw["channel"]);
  return {
    ts,
    text: typeof raw["text"] === "string" ? raw["text"] : "",
    ...(user === undefined ? {} : { user }),
    ...(username === undefined ? {} : { username }),
    ...(subtype === undefined ? {} : { subtype }),
    ...(channel === undefined ? {} : { channel }),
  };
}

export function parseConversations(body: JsonObject): readonly SlackConversation[] {
  return records(body["channels"]).flatMap((raw) => parseConversation(raw) ?? []);
}

export function parseMessages(list: unknown): readonly SlackMessage[] {
  return records(list).flatMap((raw) => parseMessage(raw) ?? []);
}

export function searchMatches(body: JsonObject): readonly SlackMessage[] {
  const messages = body["messages"];
  return parseMessages(isRecord(messages) ? messages["matches"] : undefined);
}

export function nextCursor(body: JsonObject): string | undefined {
  const meta = body["response_metadata"];
  return isRecord(meta) ? text(meta["next_cursor"]) : undefined;
}

export function userDisplayName(body: JsonObject): string | undefined {
  const user = body["user"];
  if (!isRecord(user)) return undefined;
  const profile = isRecord(user["profile"]) ? user["profile"] : {};
  return text(profile["display_name"]) ?? text(user["real_name"]) ?? text(user["name"]);
}

export function stringField(body: JsonObject, key: string): string | undefined {
  return text(body[key]);
}
