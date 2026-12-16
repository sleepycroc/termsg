import type { ChatId } from "../../core/types.ts";
import type { AxNode } from "../../platform/macos/ax-node.ts";
import { KAKAO, ROLE } from "./ax-map.ts";
import { ChatListWindow } from "./chat-list.ts";
import { ChatWindow } from "./chat-window.ts";
import { OUTSIDE_TABLES, findFirst, hasRole, textOf, windowTitle } from "./tree.ts";

const WINDOW_MENU_TITLES: readonly string[] = KAKAO.windowMenuTitles;

export function isMainWindow(window: AxNode): boolean {
  return (
    windowTitle(window) === KAKAO.mainWindowTitle ||
    findFirst(
      window,
      (node) => node.string("AXIdentifier") === KAKAO.chatroomsTabId,
      OUTSIDE_TABLES,
    ) !== undefined
  );
}

type Kind =
  | { readonly type: "main"; readonly list: ChatListWindow }
  | { readonly type: "chat"; readonly chat: ChatWindow };

interface Tracked {
  readonly node: AxNode;
  /** Set once the window is recognised; windows still loading are probed again. */
  kind: Kind | undefined;
}

function classify(node: AxNode): Kind | undefined {
  if (isMainWindow(node)) return { type: "main", list: new ChatListWindow(node) };
  const chat = new ChatWindow(node);
  return chat.composer() === undefined ? undefined : { type: "chat", chat };
}

/**
 * KakaoTalk leaves `AXWindows` empty, so windows are reached through
 * `AXFocusedWindow`/`AXMainWindow`. A window stops being either once another one
 * opens, so every window seen once is remembered, and classified once, until it
 * closes. Chat windows are bound to the chat id they were opened for, because titles
 * repeat.
 */
export class WindowTracker {
  #known: Tracked[] = [];
  readonly #bound = new Map<ChatId, ChatWindow>();

  #refresh(app: AxNode): readonly Tracked[] {
    const fresh = [
      ...app.elements("AXWindows"),
      app.element("AXFocusedWindow"),
      app.element("AXMainWindow"),
    ];
    for (const window of fresh) {
      if (window !== undefined && !this.#known.some((known) => known.node.equals(window))) {
        this.#known.push({ node: window, kind: undefined });
      }
    }
    this.#known = this.#known.filter((window) => window.node.string("AXRole") === ROLE.window);
    const open = new Set(
      this.#known.flatMap(({ kind }) => (kind?.type === "chat" ? [kind.chat] : [])),
    );
    for (const [id, chat] of this.#bound) if (!open.has(chat)) this.#bound.delete(id);
    return this.#known;
  }

  #kinds(app: AxNode): Kind[] {
    return this.#refresh(app).flatMap((window) => {
      window.kind ??= classify(window.node);
      return window.kind === undefined ? [] : [window.kind];
    });
  }

  all(app: AxNode): AxNode[] {
    return this.#refresh(app).map((window) => window.node);
  }

  main(app: AxNode): ChatListWindow | undefined {
    for (const kind of this.#kinds(app)) if (kind.type === "main") return kind.list;
    return undefined;
  }

  chats(app: AxNode): ChatWindow[] {
    return this.#kinds(app).flatMap((kind) => (kind.type === "chat" ? [kind.chat] : []));
  }

  boundTo(id: ChatId): ChatWindow | undefined {
    return this.#bound.get(id);
  }

  idOf(chat: ChatWindow): ChatId | undefined {
    for (const [id, bound] of this.#bound) if (bound === chat) return id;
    return undefined;
  }

  bind(id: ChatId, chat: ChatWindow): void {
    this.#bound.set(id, chat);
  }

  /** Binds a window nothing claims yet to `id`, if no other window holds `id`. */
  adopt(chat: ChatWindow, id: ChatId): boolean {
    if (this.#bound.has(id) || this.idOf(chat) !== undefined) return false;
    this.#bound.set(id, chat);
    return true;
  }
}

/** Presses 창 > 채팅 in KakaoTalk's menu bar, which shows the chat list window again. */
export function reopenChatList(app: AxNode): boolean {
  const bar = app.element("AXMenuBar");
  const top = bar?.elements("AXChildren").find((item) => WINDOW_MENU_TITLES.includes(textOf(item)));
  const menu = top?.elements("AXChildren").find(hasRole(ROLE.menu));
  const item = menu
    ?.elements("AXChildren")
    .find((entry) => textOf(entry) === KAKAO.chatListMenuItem);
  return item?.perform("AXPress") === true;
}
