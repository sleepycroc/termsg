import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, ROLE } from "./ax-map.ts";

export interface Search {
  readonly budget: number;
  readonly limit?: number;
  /** Roles whose subtrees are not entered (their node itself is still tested). */
  readonly skipInside?: readonly string[];
}

/** Breadth-first search that visits at most `budget` nodes below `root`. */
export function findAll(root: AxNode, match: (node: AxNode) => boolean, search: Search): AxNode[] {
  const found: AxNode[] = [];
  const queue: AxNode[] = [...root.elements("AXChildren")];
  let visited = 0;
  while (queue.length > 0 && visited < search.budget) {
    const node = queue.shift();
    if (node === undefined) break;
    visited += 1;
    if (match(node)) {
      found.push(node);
      if (found.length === search.limit) break;
    }
    const role = node.string("AXRole") ?? "";
    if (search.skipInside?.includes(role) !== true) queue.push(...node.elements("AXChildren"));
  }
  return found;
}

/** Searches for one element of a window without walking the transcript or list rows. */
export const OUTSIDE_TABLES: Search = { budget: BUDGET.window, skipInside: [ROLE.table] };

/** Keeps a found element while it still answers with its role; finds it again otherwise. */
export function revalidated(
  part: AxNode | undefined,
  role: string,
  find: () => AxNode | undefined,
): AxNode | undefined {
  return part?.string("AXRole") === role ? part : find();
}

export function findFirst(
  root: AxNode,
  match: (node: AxNode) => boolean,
  search: Search,
): AxNode | undefined {
  return findAll(root, match, { ...search, limit: 1 })[0];
}

export function hasRole(role: string): (node: AxNode) => boolean {
  return (node) => node.string("AXRole") === role;
}

export function windowTitle(window: AxNode): string {
  return (window.string("AXTitle") ?? "").normalize("NFC").trim();
}

export function textOf(node: AxNode): string {
  return (node.string("AXValue") ?? node.string("AXTitle") ?? "").normalize("NFC").trim();
}
