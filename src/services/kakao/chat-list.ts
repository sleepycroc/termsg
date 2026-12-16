import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO, ROLE } from "./ax-map.ts";
import { isUnreadCount, parseListTime } from "./time.ts";
import { findAll, findFirst, hasRole, textOf } from "./tree.ts";

export interface ListedChat {
  readonly title: string;
  readonly preview: string;
  readonly at: Date | undefined;
  readonly unread: number;
  readonly row: AxNode;
}

const LABEL_ROLES: readonly string[] = [ROLE.staticText, ROLE.textField, ROLE.textArea];

export function listName(label: string): string {
  const prefix = KAKAO.listPrefixes.find((p) => label.startsWith(p));
  return prefix === undefined ? label : label.slice(prefix.length);
}

export function chatListTable(main: AxNode): AxNode | undefined {
  return findFirst(main, hasRole(ROLE.table), { budget: BUDGET.window });
}

export function tableRows(table: AxNode): readonly AxNode[] {
  const rows = table.elements("AXRows");
  return rows.length > 0 ? rows : table.elements("AXChildren").filter(hasRole(ROLE.row));
}

export function rowCell(row: AxNode): AxNode {
  return row.elements("AXChildren").find(hasRole(ROLE.cell)) ?? row;
}

function parseUnread(text: string): number {
  return Number.parseInt(text.replaceAll(",", ""), 10) || 0;
}

export function parseChatRow(row: AxNode, now: Date): ListedChat | undefined {
  const labels = findAll(
    rowCell(row),
    (node) => LABEL_ROLES.includes(node.string("AXRole") ?? ""),
    {
      budget: BUDGET.row,
    },
  );
  let title: string | undefined;
  let unread = 0;
  let at: Date | undefined;
  const rest: string[] = [];
  for (const label of labels) {
    const text = textOf(label);
    if (text === "") continue;
    const identifier = label.string("AXIdentifier");
    const stamp = at === undefined ? parseListTime(text, now) : undefined;
    if (identifier === KAKAO.nameLabelId) title = listName(text);
    else if (identifier === KAKAO.unreadLabelId || isUnreadCount(text)) unread = parseUnread(text);
    else if (stamp !== undefined) at = stamp;
    else rest.push(text);
  }
  const name = title ?? (rest.length > 0 ? listName(rest.shift() ?? "") : undefined);
  if (name === undefined || name === "") return undefined;
  const preview = rest.find((text) => text !== name) ?? "";
  return { title: name, preview, at, unread, row };
}

export function scanChatList(main: AxNode, now: Date): ListedChat[] {
  const table = chatListTable(main);
  if (table === undefined) return [];
  return tableRows(table).flatMap((row) => parseChatRow(row, now) ?? []);
}
