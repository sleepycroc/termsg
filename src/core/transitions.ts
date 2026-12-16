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
import { assertNever, type Chat, type ServiceId } from "./types.ts";

function at(view: View): NavigatorState {
  return { view, chats: [], hits: [], candidates: [], seen: [] };
}

export function step(
  state: NavigatorState,
  effects: readonly Effect[] = [],
  output: readonly Output[] = [],
): Step {
  return { state, effects, output, quit: false };
}

export function notice(state: NavigatorState, value: Notice): Step {
  return step(state, [], [{ kind: "notice", notice: value }]);
}

export function enter(view: View, effect: Effect): Step {
  return step(at(view), [effect], [{ kind: "header", view }]);
}

export const goHome = (): Step => enter({ kind: "home" }, { kind: "loadHome" });

export const openList = (service: ServiceId): Step =>
  enter({ kind: "list", service }, { kind: "loadChats", service });

export const openChat = (chat: Chat): Step =>
  enter(
    { kind: "chat", service: chat.service, chat },
    { kind: "loadMessages", service: chat.service, chatId: chat.id, limit: MESSAGE_PAGE_SIZE },
  );

export function start(): Step {
  return goHome();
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
      return goHome();
    case "chat":
      return openList(view.service);
    case "results":
      return view.scope === "all" ? goHome() : openList(view.scope);
    default:
      return assertNever(view);
  }
}
