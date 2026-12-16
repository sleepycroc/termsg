import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO, ROLE } from "./ax-map.ts";
import { findFirst, hasRole, textOf } from "./tree.ts";

const WINDOW_MENU_TITLES = ["창", "Window"];
const CHAT_LIST_MENU_ITEM = "채팅";

export function windowTitle(window: AxNode): string {
  return (window.string("AXTitle") ?? "").normalize("NFC").trim();
}

export function isMainWindow(window: AxNode): boolean {
  return (
    windowTitle(window) === KAKAO.mainWindowTitle ||
    findFirst(window, (node) => node.string("AXIdentifier") === KAKAO.chatroomsTabId, {
      budget: BUDGET.window,
    }) !== undefined
  );
}

export function findComposer(window: AxNode): AxNode | undefined {
  return findFirst(
    window,
    (node) =>
      node.string("AXRole") === ROLE.textArea &&
      node.string("AXDescription") === KAKAO.composerDescription,
    { budget: BUDGET.window },
  );
}

/**
 * KakaoTalk leaves `AXWindows` empty, so windows are reached through
 * `AXFocusedWindow`/`AXMainWindow`. A window stops being either once another one
 * opens, so every window seen once is remembered until it closes.
 */
export class WindowTracker {
  #known: AxNode[] = [];

  all(app: AxNode): readonly AxNode[] {
    const fresh = [
      ...app.elements("AXWindows"),
      app.element("AXFocusedWindow"),
      app.element("AXMainWindow"),
    ];
    for (const window of fresh) {
      if (window !== undefined && !this.#known.some((known) => known.equals(window))) {
        this.#known.push(window);
      }
    }
    this.#known = this.#known.filter((window) => window.string("AXRole") === ROLE.window);
    return this.#known;
  }

  main(app: AxNode): AxNode | undefined {
    return this.all(app).find(isMainWindow);
  }

  chatWindows(app: AxNode): readonly AxNode[] {
    return this.all(app).filter(
      (window) => !isMainWindow(window) && findComposer(window) !== undefined,
    );
  }

  chatWindow(app: AxNode, title: string): AxNode | undefined {
    return this.chatWindows(app).find((window) => windowTitle(window) === title);
  }
}

/** Presses 창 > 채팅 in KakaoTalk's menu bar, which shows the chat list window again. */
export function reopenChatList(app: AxNode): boolean {
  const bar = app.element("AXMenuBar");
  const top = bar?.elements("AXChildren").find((item) => WINDOW_MENU_TITLES.includes(textOf(item)));
  const menu = top?.elements("AXChildren").find(hasRole(ROLE.menu));
  const item = menu?.elements("AXChildren").find((entry) => textOf(entry) === CHAT_LIST_MENU_ITEM);
  return item?.perform("AXPress") === true;
}
