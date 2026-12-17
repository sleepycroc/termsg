import { AdapterError } from "../../core/errors.ts";

export type JsonObject = Readonly<Record<string, unknown>>;

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function stringField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Instagram sends ids and microsecond timestamps as strings or as numbers. */
function idField(object: JsonObject, key: string): string | undefined {
  const value = object[key];
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" && /^\d+$/.test(value) ? value : undefined;
}

function records(value: unknown): readonly JsonObject[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function child(object: JsonObject, key: string): JsonObject {
  const value = object[key];
  return isRecord(value) ? value : {};
}

export interface IgUser {
  readonly pk: string;
  readonly name: string;
  /** `interop_messaging_user_fbid`: the id the realtime socket names a sender by. */
  readonly fbid?: string;
}

export interface IgItem {
  readonly id: string;
  readonly userId: string;
  readonly sentAt: Date;
  readonly text: string;
}

export interface IgThread {
  readonly id: string;
  /** `thread_v2_id`: the key the realtime socket names this thread by. */
  readonly key?: string;
  readonly title: string;
  readonly users: readonly IgUser[];
  /** Oldest first. */
  readonly items: readonly IgItem[];
  readonly unread: boolean;
  /** Present only when older items exist. */
  readonly olderCursor?: string;
}

export interface IgInbox {
  readonly viewer?: IgUser;
  readonly threads: readonly IgThread[];
  readonly olderCursor?: string;
}

function linkText(item: JsonObject): string {
  const link = child(item, "link");
  const text = stringField(link, "text") ?? stringField(child(link, "link_context"), "link_url");
  return text === undefined ? "[링크]" : `[링크] ${text}`;
}

export function itemText(item: JsonObject): string {
  const type = stringField(item, "item_type") ?? "";
  switch (type) {
    case "text":
      return stringField(item, "text") ?? "";
    case "link":
      return linkText(item);
    case "media":
      return child(item, "media")["media_type"] === 2 ? "[동영상]" : "[사진]";
    case "raven_media":
    case "visual_media":
      return "[사라지는 사진/동영상]";
    case "media_share":
      return "[게시물]";
    case "clip":
      return "[릴스]";
    case "story_share":
    case "reel_share":
      return "[스토리]";
    case "voice_media":
      return "[음성 메시지]";
    case "animated_media":
      return "[GIF]";
    case "like":
      return "[좋아요]";
    case "action_log":
      return stringField(child(item, "action_log"), "description") ?? "[알림]";
    default:
      return "[지원하지 않는 메시지]";
  }
}

function toUser(raw: JsonObject): IgUser | undefined {
  const pk = idField(raw, "pk") ?? idField(raw, "pk_id");
  if (pk === undefined) return undefined;
  const name = stringField(raw, "full_name") ?? stringField(raw, "username") ?? pk;
  const fbid = idField(raw, "interop_messaging_user_fbid");
  return fbid === undefined ? { pk, name } : { pk, name, fbid };
}

function toItem(raw: JsonObject): IgItem | undefined {
  const id = idField(raw, "item_id") ?? stringField(raw, "item_id");
  const micros = idField(raw, "timestamp");
  if (id === undefined || micros === undefined) return undefined;
  return {
    id,
    userId: idField(raw, "user_id") ?? "",
    sentAt: new Date(Math.floor(Number(micros) / 1000)),
    text: itemText(raw),
  };
}

function olderCursor(container: JsonObject, what: string): string | undefined {
  if (container["has_older"] !== true) return undefined;
  const cursor = stringField(container, "oldest_cursor");
  if (cursor === undefined) {
    throw new AdapterError("unavailable", `Instagram reported older ${what} without a cursor`);
  }
  return cursor;
}

function toThread(raw: JsonObject): IgThread | undefined {
  const id = stringField(raw, "thread_id") ?? idField(raw, "thread_id");
  if (id === undefined) return undefined;
  const users = records(raw["users"]).flatMap((user) => toUser(user) ?? []);
  const items = records(raw["items"])
    .flatMap((item) => toItem(item) ?? [])
    .toSorted((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
  const title =
    stringField(raw, "thread_title") ?? (users.map((user) => user.name).join(", ") || id);
  const cursor = olderCursor(raw, "items");
  const key = idField(raw, "thread_v2_id");
  const thread = {
    id,
    ...(key === undefined ? {} : { key }),
    title,
    users,
    items,
    unread: raw["read_state"] === 1,
  };
  return cursor === undefined ? thread : { ...thread, olderCursor: cursor };
}

export function parseInbox(body: JsonObject): IgInbox {
  const inbox = child(body, "inbox");
  const threads = records(inbox["threads"]).flatMap((thread) => toThread(thread) ?? []);
  const viewer = toUser(child(body, "viewer"));
  const viewerName = stringField(child(body, "viewer"), "username");
  const cursor = olderCursor(inbox, "threads");
  return {
    ...(viewer === undefined ? {} : { viewer: { ...viewer, name: viewerName ?? viewer.name } }),
    threads,
    ...(cursor === undefined ? {} : { olderCursor: cursor }),
  };
}

export function parseThread(body: JsonObject): IgThread {
  const thread = toThread(child(body, "thread"));
  if (thread === undefined) throw new AdapterError("unavailable", "Instagram returned no thread");
  return thread;
}
