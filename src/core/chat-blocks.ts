import { isMessageOf } from "./matching.ts";
import type { ChatCache, Effect, NavigatorState, Output, Step, View } from "./navigation.ts";
import { markShown } from "./read-marks.ts";
import { sameText } from "./text.ts";
import { step } from "./transitions.ts";
import type { ChatId, Message, ServiceId } from "./types.ts";

export type ChatView = Extract<View, { readonly kind: "chat" }>;

export const chatViewOf = (state: NavigatorState): ChatView | undefined =>
  state.view.kind === "chat" ? state.view : undefined;

export const withCache = (state: NavigatorState, cache: Partial<ChatCache>): NavigatorState => ({
  ...state,
  cache: { ...state.cache, ...cache },
});

export const isChat = (view: ChatView, service: ServiceId, chatId: ChatId): boolean =>
  view.service === service && view.chat.id === chatId;

function takeText(texts: readonly string[], text: string): readonly string[] | undefined {
  const index = texts.findIndex((candidate) => sameText(candidate, text));
  return index === -1 ? undefined : texts.toSpliced(index, 1);
}

/**
 * Prints the cached messages from index `from` up to `to` as one block, which becomes the shown
 * one. `titled` gives the block its own title line, numbered back from the newest message when
 * the block ends before it.
 */
export function printBlock(
  state: NavigatorState,
  view: ChatView,
  range: { readonly from: number; readonly to: number },
  titled: boolean,
  failed: string | undefined,
): Step {
  const { messages } = state.cache;
  const { from, to } = range;
  const shownMessages = messages.slice(from, to);
  const oldest = shownMessages[0];
  const newest = shownMessages.at(-1);
  const shown =
    oldest === undefined || newest === undefined
      ? state.cache.shown
      : { oldest: oldest.id, newest: newest.id };
  const older =
    to < messages.length
      ? { from: messages.length - to + 1, to: messages.length - from }
      : undefined;
  const output: Output = {
    kind: "block",
    title: titled ? { service: view.service, chat: view.chat, older } : undefined,
    messages: shownMessages,
    failed,
  };
  return step(withCache(state, { shown }), [], [output]);
}

export function latestBlock(
  state: NavigatorState,
  view: ChatView,
  titled: boolean,
  failed: string | undefined,
): Step {
  const to = state.cache.messages.length;
  return printBlock(state, view, { from: Math.max(0, to - state.pageSize), to }, titled, failed);
}

/** The opening page: merged by id with what arrived before it, printed under the header. */
export function openingLoaded(
  state: NavigatorState,
  service: ServiceId,
  chatId: ChatId,
  loaded: readonly Message[],
): Step {
  const view = chatViewOf(state);
  if (view === undefined || !isChat(view, service, chatId) || state.cache.loaded) {
    return step(state);
  }
  const ids = new Set(loaded.map((message) => message.id));
  const early = state.cache.messages.filter((message) => !ids.has(message.id));
  return latestBlock(
    withCache(state, { messages: [...loaded, ...early], loaded: true }),
    view,
    false,
    undefined,
  );
}

/**
 * The message `send` returned replaces any copy of it and ends in a latest block. Unless the
 * service's echo already came, one late own message of the same text is dropped as that echo.
 */
export function sent(state: NavigatorState, message: Message): Step {
  const view = chatViewOf(state);
  if (view === undefined || !isMessageOf(view.chat, message)) return step(state);
  const { cache } = state;
  const echoed = takeText(cache.echoed, message.text);
  const known = cache.messages.some((cached) => cached.id === message.id);
  const next = withCache(state, {
    messages: known
      ? cache.messages.map((cached) => (cached.id === message.id ? message : cached))
      : [...cache.messages, message],
    echoed: echoed ?? cache.echoed,
    lateEchoes:
      echoed === undefined && !known ? [...cache.lateEchoes, message.text] : cache.lateEchoes,
  });
  return cache.loaded ? latestBlock(next, view, true, undefined) : step(next);
}

/** A failed send still in its chat: the latest block with the unsent text last, then the error. */
export function sendFailed(
  state: NavigatorState,
  effect: Extract<Effect, { readonly kind: "send" }>,
  errors: readonly Output[],
): Step {
  const view = chatViewOf(state);
  if (view === undefined || !isChat(view, effect.service, effect.chatId) || !state.cache.loaded) {
    return step(state, [], errors);
  }
  const shown = latestBlock(state, view, true, effect.text);
  return { ...shown, output: [...shown.output, ...errors] };
}

/**
 * A message of the open chat joins the cache once and prints as one line, unless it is the echo
 * of a send: a pending send's echo waits for the message `send` returns, and a late one is dropped.
 */
export function chatIncoming(state: NavigatorState, message: Message, ownEcho: boolean): Step {
  const { cache } = state;
  if (ownEcho) return step(withCache(state, { echoed: [...cache.echoed, message.text] }));
  const late = message.fromMe ? takeText(cache.lateEchoes, message.text) : undefined;
  const dropped = late === undefined ? state : withCache(state, { lateEchoes: late });
  if (late !== undefined || cache.messages.some((cached) => cached.id === message.id)) {
    return step(dropped);
  }
  const next = {
    ...withCache(state, { messages: [...cache.messages, message] }),
    read: markShown(state.read, message),
  };
  return step(next, [], cache.loaded ? [{ kind: "message", message }] : []);
}
