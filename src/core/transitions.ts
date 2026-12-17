import {
  MESSAGE_PAGE_SIZE,
  type Effect,
  type NavigatorState,
  type Notice,
  type Output,
  type SearchScope,
  type Step,
  type View,
} from "./navigation.ts";
import { markOpened } from "./read-marks.ts";
import { assertNever, type Chat, type ServiceId } from "./types.ts";

const INITIAL: NavigatorState = {
  view: { kind: "home" },
  chats: [],
  hits: [],
  candidates: [],
  seen: [],
  read: [],
};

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
  return step({ ...INITIAL, view, read: from.read }, [effect], [{ kind: "header", view }]);
}

export const goHome = (from: NavigatorState): Step =>
  enter(from, { kind: "home" }, { kind: "loadHome" });

export const openList = (from: NavigatorState, service: ServiceId): Step =>
  enter(from, { kind: "list", service }, { kind: "loadChats", service });

export const openChat = (from: NavigatorState, chat: Chat): Step =>
  enter(
    { ...from, read: markOpened(from.read, chat) },
    { kind: "chat", service: chat.service, chat },
    { kind: "loadMessages", service: chat.service, chatId: chat.id, limit: MESSAGE_PAGE_SIZE },
  );

export function start(): Step {
  return goHome(INITIAL);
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
