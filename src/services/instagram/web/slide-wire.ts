import { AdapterError } from "../../../core/errors.ts";
import {
  child,
  idField,
  isRecord,
  PLACEHOLDER,
  records,
  stringField,
  withLink,
  type IgItem,
  type IgThread,
  type IgUser,
  type JsonObject,
} from "../wire.ts";

/**
 * Parsers for the web app's "slide" GraphQL answers (mautrix/meta
 * `pkg/instameow/slidetypes/{mailbox,thread,message,user,messagecontent}.go` at 3fd0a30). Thread ids
 * are the short id (`as_ig_direct_thread.id`), which is also the realtime key; senders are interop
 * messaging ids (`sender_fbid`), mapped to user ids through `interop_messaging_user_fbid`.
 */
export interface WebThread extends IgThread {
  readonly activityMs: number;
  /** The owner as this thread names them, `name` being the username. */
  readonly viewer?: IgUser;
}

/** Interop messaging id to user id, for senders a page does not list. */
export type People = ReadonlyMap<string, string>;

const TYPENAME_TEXT: Readonly<Record<string, string>> = {
  SlideMessageImageContent: PLACEHOLDER.photo,
  SlideMessageMultiMediaContent: PLACEHOLDER.photo,
  SlideMessageVideosContent: PLACEHOLDER.video,
  SlideMessageAudiosContent: PLACEHOLDER.voice,
  SlideMessageAnimatedMediaContent: PLACEHOLDER.gif,
  SlideMessageRavenImageContent: PLACEHOLDER.viewOnce,
  SlideMessageRavenVideoContent: PLACEHOLDER.viewOnce,
  SlideMessageStoreStickerContent: PLACEHOLDER.sticker,
  SlideMessageAvatarStickerXMAContent: PLACEHOLDER.sticker,
  SlideMessageCutoutStickerXMAContent: PLACEHOLDER.sticker,
  SlideMessageAIStickerXMAContent: PLACEHOLDER.sticker,
  SlideMessageMusicStickerXMAContent: PLACEHOLDER.sticker,
};

export function slideText(node: JsonObject): string {
  const content = child(node, "content");
  const typename = stringField(content, "__typename");
  const plain = stringField(node, "text_body") ?? stringField(content, "text_body");
  const snippet = stringField(node, "igd_snippet");
  if (typename === undefined || typename === "SlideMessageText") {
    return plain ?? snippet ?? PLACEHOLDER.unsupported;
  }
  if (typename === "SlideMessageXMAContent") {
    const xma = child(content, "xma");
    return withLink(
      stringField(content, "xma_text_body") ??
        stringField(xma, "title_text") ??
        stringField(xma, "target_url"),
    );
  }
  if (typename === "SlideMessageAdminText") {
    const text = records(content["text_fragments"])
      .flatMap((fragment) => stringField(fragment, "plaintext") ?? [])
      .join("");
    return text === "" ? PLACEHOLDER.notice : text;
  }
  return TYPENAME_TEXT[typename] ?? PLACEHOLDER.unsupported;
}

function toUser(raw: JsonObject, nameFirst: "full_name" | "username"): IgUser | undefined {
  const pk = idField(raw, "id");
  if (pk === undefined) return undefined;
  const other = nameFirst === "full_name" ? "username" : "full_name";
  const name = stringField(raw, nameFirst) ?? stringField(raw, other) ?? pk;
  const fbid = idField(raw, "interop_messaging_user_fbid");
  return fbid === undefined || fbid === "0" ? { pk, name } : { pk, name, fbid };
}

/** `message_id` first, because realtime deltas carry it; else the node's `id`. */
function toItem(node: JsonObject, people: People): IgItem | undefined {
  const id = stringField(node, "message_id") ?? stringField(node, "id");
  const ms = idField(node, "timestamp_ms");
  if (id === undefined || ms === undefined) return undefined;
  const sender = idField(node, "sender_fbid") ?? "";
  return {
    id,
    userId: people.get(sender) ?? sender,
    sentAt: new Date(Number(ms)),
    text: slideText(node),
  };
}

/** A message page's items, oldest first (Instagram sends them newest first), and its cursor. */
export function slideMessages(
  container: JsonObject,
  people: People,
): { readonly items: readonly IgItem[]; readonly olderCursor?: string } {
  const page = child(container, "slide_messages");
  const items = records(page["edges"])
    .flatMap((edge) => toItem(child(edge, "node"), people) ?? [])
    .toReversed();
  const info = child(page, "page_info");
  if (info["has_next_page"] !== true) return { items };
  const cursor = stringField(info, "end_cursor");
  if (cursor === undefined) {
    throw new AdapterError("unavailable", "Instagram reported older messages without a cursor");
  }
  return { items, olderCursor: cursor };
}

/** The viewer's read watermark at or after the last activity means read, unless marked unread. */
function isUnread(raw: JsonObject, viewer: IgUser | undefined, activityMs: number): boolean {
  if (raw["marked_as_unread"] === true) return true;
  const receipt = records(raw["slide_read_receipts"]).find(
    (entry) => viewer?.fbid !== undefined && idField(entry, "participant_fbid") === viewer.fbid,
  );
  const watermark = receipt === undefined ? undefined : idField(receipt, "watermark_timestamp_ms");
  return watermark === undefined || Number(watermark) < activityMs;
}

export function slideThread(wrapper: unknown, known: People): WebThread | undefined {
  const raw = isRecord(wrapper) ? wrapper["as_ig_direct_thread"] : undefined;
  if (!isRecord(raw)) return undefined;
  const id = idField(raw, "id");
  if (id === undefined) return undefined;
  const viewer = toUser(child(raw, "viewer"), "username");
  const users = records(raw["users"]).flatMap((user) => {
    const parsed = toUser(user, "full_name");
    return parsed === undefined || parsed.pk === viewer?.pk ? [] : [parsed];
  });
  const people = new Map(known);
  for (const user of viewer === undefined ? users : [...users, viewer]) {
    if (user.fbid !== undefined) people.set(user.fbid, user.pk);
  }
  const activityMs = Number(idField(raw, "last_activity_timestamp_ms") ?? 0);
  const title =
    stringField(raw, "thread_title") ?? (users.map((user) => user.name).join(", ") || id);
  return {
    id,
    key: id,
    title,
    users,
    ...slideMessages(raw, people),
    unread: isUnread(raw, viewer, activityMs),
    activityMs,
    ...(viewer === undefined ? {} : { viewer }),
  };
}

export interface SlideInbox {
  readonly threads: readonly WebThread[];
  readonly seqId?: bigint;
}

export const MAILBOX = "get_slide_mailbox_for_iris_subscription";

/** The inbox's first page: folder threads, then pinned ones, each id once, null threads skipped. */
export function slideInbox(data: JsonObject, known: People): SlideInbox {
  const mailbox = child(data, MAILBOX);
  const wrappers = [
    ...records(child(mailbox, "threads_by_folder")["edges"]).map((edge) => edge["node"]),
    ...records(mailbox["pinned_threads_v2"]),
  ];
  const threads = new Map<string, WebThread>();
  for (const wrapper of wrappers) {
    const thread = slideThread(wrapper, known);
    if (thread !== undefined && !threads.has(thread.id)) threads.set(thread.id, thread);
  }
  const seq = idField(mailbox, "iris_inactive_subscription_uq_seq_id");
  return { threads: [...threads.values()], ...(seq === undefined ? {} : { seqId: BigInt(seq) }) };
}

export const SENT = "xig_direct_text_send_with_slide_messaging_response";

export function slideSent(data: JsonObject): { readonly id: string; readonly sentAt: Date } {
  const sent = child(data, SENT);
  const id = stringField(sent, "message_id") ?? stringField(sent, "id");
  if (id === undefined) {
    throw new AdapterError(
      "uncertain",
      "Instagram accepted the send without a message id; check the chat before resending",
    );
  }
  const ms = idField(sent, "timestamp_ms");
  return { id, sentAt: ms === undefined ? new Date() : new Date(Number(ms)) };
}
