import { AdapterError } from "../../core/errors.ts";
import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO, ROLE } from "./ax-map.ts";
import type { ChatRef } from "./chat-ids.ts";
import { rowCell, type ChatListWindow, type ListedChat } from "./chat-list.ts";
import type { ChatWindow } from "./chat-window.ts";
import type { KakaoApp, KakaoSession } from "./session.ts";
import { OUTSIDE_TABLES, findFirst, hasRole, textOf, windowTitle } from "./tree.ts";

const OPEN_ITEM_TITLES: readonly string[] = KAKAO.openItemTitles;

function unavailable(message: string): AdapterError {
  return new AdapterError("unavailable", message);
}

function searchField(main: ChatListWindow): AxNode {
  const field = findFirst(
    main.node,
    (node) => node.string("AXSubrole") === KAKAO.searchSubrole,
    OUTSIDE_TABLES,
  );
  if (field === undefined) throw unavailable("KakaoTalk's chat list search field was not found");
  return field;
}

function clearSearch(field: AxNode): void {
  const cancel = field
    .elements("AXChildren")
    .find((child) => child.string("AXDescription") === KAKAO.searchCancelDescription);
  if (cancel?.perform("AXPress") !== true) field.set("AXValue", "");
}

function menuOf(cell: AxNode): AxNode | undefined {
  return (
    cell.elements("AXChildren").find(hasRole(ROLE.menu)) ??
    findFirst(cell, hasRole(ROLE.menu), { budget: BUDGET.row })
  );
}

async function withKakaoInFront<T>(
  session: KakaoSession,
  { app }: KakaoApp,
  run: () => Promise<T>,
): Promise<T> {
  if (app.boolean("AXFrontmost") === true) return run();
  const previous = session.deps.system.systemWide().element("AXFocusedApplication");
  app.set("AXFrontmost", true);
  await session.waitFor(() => (app.boolean("AXFrontmost") === true ? true : undefined));
  try {
    return await run();
  } finally {
    previous?.set("AXFrontmost", true);
  }
}

async function filteredRow(
  session: KakaoSession,
  main: ChatListWindow,
  field: AxNode,
  chat: ChatRef,
): Promise<ListedChat> {
  field.set("AXFocused", true);
  field.set("AXValue", "");
  if (!field.set("AXSelectedText", chat.title)) {
    throw unavailable("could not type into KakaoTalk's chat list search field");
  }
  const row = await session.waitFor(
    () =>
      main.scan(session.deps.now()).filter((listed) => listed.title === chat.title)[
        chat.occurrence
      ],
  );
  if (row === undefined) throw unavailable(`KakaoTalk has no chat named ${chat.title}`);
  return row;
}

async function pressOpenItem(session: KakaoSession, row: ListedChat): Promise<void> {
  const cell = rowCell(row.row);
  cell.perform("AXShowMenu");
  const menu = await session.waitFor(() => menuOf(cell));
  if (menu === undefined) throw unavailable("KakaoTalk did not show the chat row's menu");
  const items = menu
    .elements("AXChildren")
    .filter((item) => OPEN_ITEM_TITLES.includes(textOf(item)));
  const [item] = items;
  if (items.length !== 1 || item === undefined || !item.perform("AXPress")) {
    menu.perform("AXCancel");
    throw unavailable("the chat row's menu has no single 채팅방 열기 item");
  }
}

/** The open window already bound to the chat, or adopted when its title is the chat's alone. */
function openWindow(session: KakaoSession, kakao: KakaoApp, chat: ChatRef): ChatWindow | undefined {
  const windows = session.windows;
  const open = windows.chats(kakao.app);
  const bound = windows.boundTo(chat.id);
  if (bound !== undefined) return bound;
  const titled = open.filter(
    (window) => windows.idOf(window) === undefined && windowTitle(window.node) === chat.title,
  );
  const [only] = titled;
  if (!chat.shared && titled.length === 1 && only !== undefined && windows.adopt(only, chat.id)) {
    return only;
  }
  if (titled.length > 0) {
    throw unavailable(
      `a window titled ${chat.title} is open but cannot be told apart from other chats with that title; close it and try again`,
    );
  }
  return undefined;
}

/**
 * Returns the chat's window, opening it when needed. Rows reject `AXPress`, so the
 * only route is: filter the list through `AXSelectedText`, `AXShowMenu` on the
 * row's cell, press 채팅방 열기. The menu appears only while KakaoTalk is in front.
 * Titles repeat, so the window opened is the new one that appears after the press,
 * and it stays bound to the chat id.
 */
export async function openChat(
  session: KakaoSession,
  kakao: KakaoApp,
  chat: ChatRef,
): Promise<ChatWindow> {
  const open = openWindow(session, kakao, chat);
  if (open !== undefined) return open;
  const before = session.windows.all(kakao.app);
  const main = await session.chatList(kakao.app);
  const field = searchField(main);
  await withKakaoInFront(session, kakao, async () => {
    try {
      await pressOpenItem(session, await filteredRow(session, main, field, chat));
    } finally {
      clearSearch(field);
    }
  });
  const window = await session.waitFor(() =>
    session.windows
      .chats(kakao.app)
      .find(
        (candidate) =>
          !before.some((node) => node.equals(candidate.node)) &&
          windowTitle(candidate.node) === chat.title,
      ),
  );
  if (window === undefined) throw unavailable(`no new window titled ${chat.title} appeared`);
  session.windows.bind(chat.id, window);
  return window;
}
