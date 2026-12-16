import { AdapterError } from "../../core/errors.ts";
import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO, ROLE } from "./ax-map.ts";
import type { ChatRef } from "./chat-ids.ts";
import { rowCell, scanChatList, type ListedChat } from "./chat-list.ts";
import type { KakaoApp, KakaoSession } from "./session.ts";
import { findFirst, hasRole, textOf } from "./tree.ts";

const OPEN_ITEM_TITLES: readonly string[] = KAKAO.openItemTitles;

function unavailable(message: string): AdapterError {
  return new AdapterError("unavailable", message);
}

function searchField(main: AxNode): AxNode {
  const field = findFirst(main, (node) => node.string("AXSubrole") === KAKAO.searchSubrole, {
    budget: BUDGET.window,
  });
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
  main: AxNode,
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
      scanChatList(main, session.deps.now()).filter((listed) => listed.title === chat.title)[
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

/**
 * Returns the chat's window, opening it when needed. Rows reject `AXPress`, so the
 * only route is: filter the list through `AXSelectedText`, `AXShowMenu` on the
 * row's cell, press 채팅방 열기. The menu appears only while KakaoTalk is in front.
 */
export async function openChat(
  session: KakaoSession,
  kakao: KakaoApp,
  chat: ChatRef,
): Promise<AxNode> {
  const open = session.windows.chatWindow(kakao.app, chat.title);
  if (open !== undefined) return open;
  const main = await session.chatList(kakao.app);
  const field = searchField(main);
  await withKakaoInFront(session, kakao, async () => {
    try {
      await pressOpenItem(session, await filteredRow(session, main, field, chat));
    } finally {
      clearSearch(field);
    }
  });
  const window = await session.waitFor(() => session.windows.chatWindow(kakao.app, chat.title));
  if (window === undefined) throw unavailable(`no window titled ${chat.title} appeared`);
  return window;
}
