import {
  assertNever,
  chatId,
  messageId,
  type Chat,
  type ChatId,
  type Message,
} from "../../core/types.ts";
import type { SlackCall, SlackParams } from "./api.ts";
import type { UserNames } from "./users.ts";
import {
  nextCursor,
  parseConversations,
  parseMessages,
  type SlackConversation,
  type SlackMessage,
} from "./wire.ts";

const CONVERSATION_TYPES = "public_channel,private_channel,mpim,im";
const LIST_PAGE_SIZE = 200;
const HIDDEN_SUBTYPES: ReadonlySet<string> = new Set([
  "message_changed",
  "message_deleted",
  "message_replied",
]);

export interface Workspace {
  readonly call: SlackCall;
  readonly names: UserNames;
  /** The owner's user id, from `auth.test`. */
  readonly self: () => Promise<string>;
}

export function isShownMessage(message: SlackMessage): boolean {
  return message.subtype === undefined || !HIDDEN_SUBTYPES.has(message.subtype);
}

export function slackTsToDate(ts: string): Date {
  return new Date(Math.round(Number(ts) * 1000));
}

export async function toMessage(
  workspace: Workspace,
  chat: ChatId,
  raw: SlackMessage,
): Promise<Message> {
  const [self, sender] = await Promise.all([
    workspace.self(),
    raw.user === undefined ? Promise.resolve(raw.username ?? "unknown") : workspace.names(raw.user),
  ]);
  return {
    service: "slack",
    chatId: chat,
    id: messageId(raw.ts),
    sender,
    fromMe: raw.user !== undefined && raw.user === self,
    text: raw.text,
    sentAt: slackTsToDate(raw.ts),
  };
}

async function title(workspace: Workspace, conversation: SlackConversation): Promise<string> {
  switch (conversation.kind) {
    case "channel":
      return `#${conversation.name ?? conversation.id}`;
    case "im":
      return conversation.user === undefined ? conversation.id : workspace.names(conversation.user);
    case "mpim":
      return conversation.name ?? conversation.id;
    default:
      return assertNever(conversation.kind);
  }
}

function isJoined(conversation: SlackConversation): boolean {
  return conversation.kind !== "channel" || conversation.isMember;
}

async function joinedConversations(call: SlackCall): Promise<SlackConversation[]> {
  const found: SlackConversation[] = [];
  let cursor: string | undefined;
  do {
    const params: SlackParams = {
      types: CONVERSATION_TYPES,
      exclude_archived: true,
      limit: LIST_PAGE_SIZE,
      ...(cursor === undefined ? {} : { cursor }),
    };
    const body = await call("conversations.list", params);
    found.push(...parseConversations(body).filter(isJoined));
    cursor = nextCursor(body);
  } while (cursor !== undefined);
  return found;
}

export async function listChats(workspace: Workspace): Promise<Chat[]> {
  const conversations = await joinedConversations(workspace.call);
  return Promise.all(
    conversations.map(async (conversation): Promise<Chat> => ({
      service: "slack",
      id: chatId(conversation.id),
      title: await title(workspace, conversation),
      unread: 0,
    })),
  );
}

export interface HistoryWindow {
  readonly limit: number;
  readonly beforeTs?: string;
  readonly afterTs?: string;
}

/**
 * Oldest first. Slack pages newest first, so a window with `afterTs` follows
 * `has_more` until every message after it is read; otherwise one page is read.
 */
export async function history(
  workspace: Workspace,
  chat: ChatId,
  window: HistoryWindow,
): Promise<Message[]> {
  const found: SlackMessage[] = [];
  let cursor: string | undefined;
  do {
    const body = await workspace.call("conversations.history", {
      channel: chat,
      limit: window.limit,
      inclusive: false,
      ...(window.beforeTs === undefined ? {} : { latest: window.beforeTs }),
      ...(window.afterTs === undefined ? {} : { oldest: window.afterTs }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    found.push(...parseMessages(body["messages"]));
    cursor =
      window.afterTs !== undefined && body["has_more"] === true ? nextCursor(body) : undefined;
  } while (cursor !== undefined);
  const shown = found.filter(isShownMessage);
  const oldestFirst = shown.toSorted((a, b) => Number(a.ts) - Number(b.ts));
  return Promise.all(oldestFirst.map((raw) => toMessage(workspace, chat, raw)));
}
