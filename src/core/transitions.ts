import {
  DEFAULT_PAGE_SIZE,
  EMPTY_CACHE,
  type Effect,
  type NavigatorState,
  type Notice,
  type Output,
  type SearchScope,
  type Step,
  type View,
} from "./navigation.ts";
import { numbered, pickNamed } from "./matching.ts";
import { markOpened } from "./read-marks.ts";
import { assertNever, type Chat, type ServiceId } from "./types.ts";

const INITIAL: NavigatorState = {
  view: { kind: "home" },
  chats: [],
  hits: [],
  candidates: [],
  pick: undefined,
  cache: EMPTY_CACHE,
  read: [],
  pageSize: DEFAULT_PAGE_SIZE,
};

/** What outlives a screen change: the read marks and the page size. */
const kept = ({ read, pageSize }: NavigatorState) => ({ read, pageSize });

export function step(
  state: NavigatorState,
  effects: readonly Effect[] = [],
  output: readonly Output[] = [],
): Step {
  return { state, effects, output, quit: false, account: undefined };
}

export function notice(state: NavigatorState, value: Notice): Step {
  return step(state, [], [{ kind: "notice", notice: value }]);
}

/** Moves to a fresh `view`, keeping only what outlives a screen. */
export function enter(from: NavigatorState, view: View, effect: Effect): Step {
  return step({ ...INITIAL, ...kept(from), view }, [effect], [{ kind: "header", view }]);
}

export const goHome = (from: NavigatorState): Step =>
  enter(from, { kind: "home" }, { kind: "loadHome" });

export const openList = (from: NavigatorState, service: ServiceId): Step =>
  enter(from, { kind: "list", service }, { kind: "loadChats", service });

/**
 * `/<service> <name>`: loads the list like `openList` but prints nothing yet, because a single
 * match opens the chat without the list (`pickLoaded`).
 */
export const openNamed = (from: NavigatorState, service: ServiceId, name: string): Step =>
  step({ ...INITIAL, ...kept(from), view: { kind: "list", service }, pick: name }, [
    { kind: "loadChats", service },
  ]);

/** Applies the pending `pick` to the loaded list: the chat, the candidates, or the no-match list. */
export function pickLoaded(state: NavigatorState, name: string): Step {
  const header: Output = { kind: "header", view: state.view };
  const list: Output = { kind: "chatList", entries: numbered(state.chats), showService: false };
  const result = pickNamed(state.chats, name);
  switch (result.kind) {
    case "picked":
      return openChat(state, result.chat);
    case "ambiguous":
      return step(
        { ...state, candidates: result.candidates },
        [],
        [header, { kind: "candidates", query: name, entries: numbered(result.candidates) }],
      );
    case "noMatch":
      return step(
        state,
        [],
        [header, list, { kind: "notice", notice: { code: "noMatch", query: name } }],
      );
    case "badNumber": {
      const { number, max } = result;
      return step(
        state,
        [],
        [header, list, { kind: "notice", notice: { code: "badNumber", number, max } }],
      );
    }
    default:
      return assertNever(result);
  }
}

export const openChat = (from: NavigatorState, chat: Chat): Step =>
  enter(
    { ...from, read: markOpened(from.read, chat) },
    { kind: "chat", service: chat.service, chat },
    { kind: "loadMessages", service: chat.service, chatId: chat.id, limit: from.pageSize },
  );

export interface StartOptions {
  /** Messages per chat page; `DEFAULT_PAGE_SIZE` when absent. */
  readonly pageSize?: number;
}

export function start(options: StartOptions = {}): Step {
  return goHome({ ...INITIAL, pageSize: options.pageSize ?? DEFAULT_PAGE_SIZE });
}

export function scopeOf(view: View): SearchScope {
  switch (view.kind) {
    case "home":
      return "all";
    case "list":
    case "chat":
      return view.service;
    case "results":
      return view.scope;
    default:
      return assertNever(view);
  }
}

export function back(state: NavigatorState): Step {
  const { view } = state;
  switch (view.kind) {
    case "home":
      return notice(state, { code: "alreadyHome" });
    case "list":
      return goHome(state);
    case "chat":
      return openList(state, view.service);
    case "results":
      return view.scope === "all" ? goHome(state) : openList(state, view.scope);
    default:
      return assertNever(view);
  }
}
