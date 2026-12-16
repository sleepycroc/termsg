import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO, ROLE } from "./ax-map.ts";
import { isUnreadCount, parseListTime } from "./time.ts";
import { OUTSIDE_TABLES, findAll, findFirst, hasRole, revalidated, textOf } from "./tree.ts";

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

function rowLabels(cell: AxNode): AxNode[] {
  return findAll(cell, (node) => LABEL_ROLES.includes(node.string("AXRole") ?? ""), {
    budget: BUDGET.row,
  });
}

export function parseChatRow(row: AxNode, now: Date): ListedChat | undefined {
  const labels = rowLabels(rowCell(row));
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

interface RowProbe {
  readonly row: AxNode;
  readonly cell: AxNode;
  readonly width: number;
  readonly labels: readonly AxNode[];
}

/** The main window's chat list, with its table and the top rows' labels cached. */
export class ChatListWindow {
  readonly node: AxNode;
  #table: AxNode | undefined;
  #probes: readonly RowProbe[] = [];

  constructor(node: AxNode) {
    this.node = node;
  }

  table(): AxNode | undefined {
    this.#table = revalidated(this.#table, ROLE.table, () =>
      findFirst(this.node, hasRole(ROLE.table), OUTSIDE_TABLES),
    );
    return this.#table;
  }

  scan(now: Date): ListedChat[] {
    const table = this.table();
    if (table === undefined) return [];
    return tableRows(table).flatMap((row) => parseChatRow(row, now) ?? []);
  }

  /**
   * Row count plus the label texts of the top rows, read through cached label elements.
   * A chat that gets a message moves up and changes its preview or unread count.
   */
  signature(): string | undefined {
    const table = this.table();
    if (table === undefined) return undefined;
    const rows = tableRows(table);
    this.#probes = rows.slice(0, BUDGET.watchListRows).map((row) => this.#probe(row));
    const tops = this.#probes.map((probe) => probe.labels.map(textOf).join("\u001f"));
    return [String(rows.length), ...tops].join("\u001e");
  }

  #probe(row: AxNode): RowProbe {
    const known = this.#probes.find((probe) => probe.row.equals(row));
    if (known !== undefined && known.cell.elements("AXChildren").length === known.width) {
      return known;
    }
    const cell = rowCell(row);
    return { row, cell, width: cell.elements("AXChildren").length, labels: rowLabels(cell) };
  }
}
