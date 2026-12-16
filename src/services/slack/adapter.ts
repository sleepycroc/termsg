import type { Adapter, AdapterContext, MessagePage } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import {
  assertNever,
  chatId,
  messageId,
  type AdapterEvent,
  type ChatId,
  type Message,
} from "../../core/types.ts";
import { slackApi, type SlackCall } from "./api.ts";
import { slackTokens, type SlackOptions } from "./config.ts";
import {
  history,
  isShownMessage,
  listChats,
  slackTsToDate,
  toMessage,
  type Workspace,
} from "./conversations.ts";
import { startSocketMode } from "./socket-mode.ts";
import { userNames } from "./users.ts";
import { searchMatches, stringField, type SlackMessage } from "./wire.ts";

const POLL_PAGE_SIZE = 100;
const SEARCH_PAGE_SIZE = 50;

interface OpenChat {
  readonly chat: ChatId;
  readonly newestTs?: string;
}

function selfLookup(call: SlackCall): () => Promise<string> {
  let pending: Promise<string> | undefined;
  return () => {
    pending ??= call("auth.test").then((body) => {
      const id = stringField(body, "user_id");
      if (id === undefined) throw new AdapterError("auth", "Slack auth.test returned no user id");
      return id;
    });
    pending.catch(() => {
      pending = undefined;
    });
    return pending;
  };
}

function sendFailure(error: unknown): unknown {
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

/** `auth.test` or `users.info` failed before `chat.postMessage` ran, so nothing was posted. */
function preSendFailure(error: unknown): unknown {
  if (!(error instanceof AdapterError)) return error;
  switch (error.kind) {
    case "network":
    case "unavailable":
    case "uncertain":
      return new AdapterError("not_sent", error.message, { cause: error });
    case "auth":
    case "permission":
    case "rate_limited":
    case "unsupported":
    case "not_sent":
      return error;
    default:
      return assertNever(error.kind);
  }
}

function urlOf(body: Readonly<Record<string, unknown>>): string {
  const url = stringField(body, "url");
  if (url === undefined) throw new AdapterError("unavailable", "Slack returned no Socket Mode URL");
  return url;
}

export function createSlackAdapter(ctx: AdapterContext, options: SlackOptions): Adapter {
  const tokens = slackTokens(ctx.credentials);
  const call = slackApi(tokens.userToken, options);
  const workspace: Workspace = { call, names: userNames(call), self: selfLookup(call) };
  const listeners = new Set<(event: AdapterEvent) => void>();
  let openChat: OpenChat | undefined;
  let stopRealtime: (() => void) | undefined;

  const emit = (event: AdapterEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const emitError = (error: unknown): void => {
    emit({ type: "error", error: error instanceof Error ? error : new Error(String(error)) });
  };

  const deliver = (raw: SlackMessage): void => {
    if (raw.channel === undefined || !isShownMessage(raw)) return;
    toMessage(workspace, chatId(raw.channel), raw).then(
      (message) => emit({ type: "message", message }),
      emitError,
    );
  };

  const pollOpenChat = async (): Promise<void> => {
    const target = openChat;
    if (target === undefined) return;
    const fresh = await history(workspace, target.chat, {
      limit: POLL_PAGE_SIZE,
      ...(target.newestTs === undefined ? {} : { afterTs: target.newestTs }),
    });
    const newest = fresh.at(-1);
    if (newest === undefined) return;
    if (openChat?.chat === target.chat) openChat = { chat: target.chat, newestTs: newest.id };
    for (const message of fresh) emit({ type: "message", message });
  };

  const startRealtime = (): (() => void) => {
    if (tokens.appToken === undefined)
      return options.pollTicker(() => pollOpenChat().catch(emitError));
    const appCall = slackApi(tokens.appToken, options);
    const socket = startSocketMode({
      openUrl: async () => urlOf(await appCall("apps.connections.open")),
      onMessage: deliver,
      onError: emitError,
      sleep: options.sleep,
    });
    return () => socket.close();
  };

  return {
    listChats() {
      // Every Slack screen but a chat (and home and search) loads the Slack chat list, so the
      // owner has left the open chat. Another service's list does not call this; polling then
      // continues until the next home, search or Slack list.
      openChat = undefined;
      return listChats(workspace);
    },
    async fetchMessages(id: ChatId, page: MessagePage) {
      const messages = await history(workspace, id, {
        limit: page.limit,
        ...(page.before === undefined ? {} : { beforeTs: page.before }),
      });
      if (page.before === undefined) {
        const newest = messages.at(-1);
        openChat = newest === undefined ? { chat: id } : { chat: id, newestTs: newest.id };
      }
      return messages;
    },
    async send(id: ChatId, text: string): Promise<Message> {
      const sender = await workspace
        .self()
        .then(workspace.names)
        .catch((error: unknown) => {
          throw preSendFailure(error);
        });
      const body = await call("chat.postMessage", { channel: id, text }).catch((error: unknown) => {
        throw sendFailure(error);
      });
      const ts = stringField(body, "ts");
      if (ts === undefined)
        throw new AdapterError("uncertain", "Slack accepted the post without a ts");
      return {
        service: "slack",
        chatId: id,
        id: messageId(ts),
        sender,
        fromMe: true,
        text,
        sentAt: slackTsToDate(ts),
      };
    },
    async search(query: string) {
      const body = await call("search.messages", {
        query,
        count: SEARCH_PAGE_SIZE,
        sort: "timestamp",
        sort_dir: "desc",
      });
      return Promise.all(
        searchMatches(body).flatMap((match) =>
          match.channel === undefined ? [] : [toMessage(workspace, chatId(match.channel), match)],
        ),
      );
    },
    subscribe(listener) {
      listeners.add(listener);
      stopRealtime ??= startRealtime();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopRealtime?.();
        stopRealtime = undefined;
      };
    },
    async close() {
      listeners.clear();
      stopRealtime?.();
      stopRealtime = undefined;
    },
  };
}
