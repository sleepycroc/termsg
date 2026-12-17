import {
  chatViewOf,
  isChat,
  openingLoaded,
  printBlock,
  sendFailed,
  withCache,
  type ChatView,
} from "./chat-blocks.ts";
import type { Command } from "./input.ts";
import type { Effect, NavigatorInput, NavigatorState, Output, Step } from "./navigation.ts";
import { notice, step } from "./transitions.ts";
import { assertNever, type Message, type MessageId } from "./types.ts";

const indexOf = (messages: readonly Message[], id: MessageId | undefined): number => {
  const index = messages.findIndex((message) => message.id === id);
  return index === -1 ? messages.length : index;
};

/** Where the shown block starts in the cache; the end of it when no block was printed yet. */
const shownStart = ({ cache }: NavigatorState): number =>
  indexOf(cache.messages, cache.shown?.oldest);

const noOlder = (state: NavigatorState, view: ChatView): Step =>
  notice(state, { code: "noOlder", kakao: view.service === "kakao" });

function olderFrom(state: NavigatorState, view: ChatView, count: number): Step {
  const start = shownStart(state);
  return start === 0
    ? noOlder(state, view)
    : printBlock(state, view, { from: Math.max(0, start - count), to: start }, true, undefined);
}

/**
 * `/이전 [n]`: the `count` messages just before the last printed block. When the cache lacks
 * them it fetches `count` messages before its oldest one, unless history is already exhausted.
 */
function pageOlder(state: NavigatorState, view: ChatView, count: number): Step {
  const { cache } = state;
  if (!cache.loaded || cache.olderPending !== undefined) {
    return notice(state, { code: "loadingOlder" });
  }
  const oldest = cache.messages[0];
  if (shownStart(state) >= count || cache.exhausted || oldest === undefined) {
    return olderFrom(state, view, count);
  }
  const before = oldest.id;
  const load: Effect = {
    kind: "loadMessages",
    service: view.service,
    chatId: view.chat.id,
    limit: count,
    before,
  };
  return step(withCache(state, { olderPending: { before, count } }), [load]);
}

/**
 * A loaded page: the opening one, or a fetched older page whose new messages go first before the
 * pending `/이전` prints. A page for another chat or another fetch is ignored.
 */
export function messagesLoaded(
  state: NavigatorState,
  input: Extract<NavigatorInput, { readonly kind: "messagesLoaded" }>,
): Step {
  const { service, chatId, before, messages: loaded } = input;
  if (before === undefined) return openingLoaded(state, service, chatId, loaded);
  const view = chatViewOf(state);
  const pending = state.cache.olderPending;
  if (view === undefined || !isChat(view, service, chatId) || pending?.before !== before) {
    return step(state);
  }
  const known = new Set(state.cache.messages.map((message) => message.id));
  const fresh = loaded.filter((message) => !known.has(message.id));
  const next = withCache(state, {
    messages: [...fresh, ...state.cache.messages],
    olderPending: undefined,
    exhausted: fresh.length === 0,
  });
  return olderFrom(next, view, pending.count);
}

/** A failed older fetch frees `/이전` again; a failed send shows in its chat's block. */
export function chatEffectFailed(
  state: NavigatorState,
  effect: Effect,
  errors: readonly Output[],
): Step {
  switch (effect.kind) {
    case "send":
      return sendFailed(state, effect, errors);
    case "loadMessages":
      break;
    case "loadHome":
    case "loadChats":
    case "search":
      return step(state, [], errors);
    default:
      return assertNever(effect);
  }
  const { olderPending } = state.cache;
  const view = chatViewOf(state);
  const ours =
    view !== undefined &&
    isChat(view, effect.service, effect.chatId) &&
    olderPending?.before === effect.before;
  return step(ours ? withCache(state, { olderPending: undefined }) : state, [], errors);
}

/** `/다음 [n]`: the `count` messages just after the last printed block, from the cache only. */
function pageNewer(state: NavigatorState, view: ChatView, count: number): Step {
  const { messages, shown } = state.cache;
  const end = shown === undefined ? messages.length : indexOf(messages, shown.newest) + 1;
  return end >= messages.length
    ? notice(state, { code: "newest" })
    : printBlock(
        state,
        view,
        { from: end, to: Math.min(messages.length, end + count) },
        true,
        undefined,
      );
}

/** `/이전` and `/다음` page the open chat; anywhere else they only say so. */
export function page(
  state: NavigatorState,
  command: Extract<Command, { readonly name: "older" | "newer" }>,
): Step {
  const view = chatViewOf(state);
  if (view === undefined) return notice(state, { code: "chatOnly" });
  const count = command.count ?? state.pageSize;
  return command.name === "older" ? pageOlder(state, view, count) : pageNewer(state, view, count);
}
