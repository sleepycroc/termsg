import { AdapterError } from "../../core/errors.ts";
import type { AxNode } from "../../platform/macos/ax-node.ts";
import { ROLE } from "./ax-map.ts";
import { liveDeps } from "./index.ts";
import { KakaoSession } from "./session.ts";

const NODE_BUDGET = 4_000;
const VALUE_CHARS = 12;
/** Message bubbles and the composer: their text is never written to a dump. */
const UNDUMPED_VALUE_ROLES: readonly string[] = [ROLE.textArea, ROLE.textField];

function describe(node: AxNode): string {
  const role = node.string("AXRole");
  const parts = [role ?? "?"];
  const subrole = node.string("AXSubrole");
  if (subrole !== undefined) parts.push(`subrole=${subrole}`);
  for (const attribute of ["AXIdentifier", "AXTitle", "AXDescription", "AXValue"] as const) {
    if (attribute === "AXValue" && UNDUMPED_VALUE_ROLES.includes(role ?? "")) continue;
    const value = node.string(attribute);
    if (value !== undefined && value !== "") {
      const short = value.length > VALUE_CHARS ? `${value.slice(0, VALUE_CHARS)}…` : value;
      parts.push(`${attribute.slice(2).toLowerCase()}=${JSON.stringify(short)}`);
    }
  }
  const frame = node.frame();
  if (frame !== undefined) {
    parts.push(`frame=${[frame.x, frame.y, frame.width, frame.height].map(Math.round).join(",")}`);
  }
  return parts.join(" ");
}

/** Depth-first, indented, at most `budget` nodes in total across all roots. */
export function dumpTree(roots: readonly AxNode[], budget = NODE_BUDGET): string[] {
  const lines: string[] = [];
  const stack = roots.toReversed().map((node) => ({ node, depth: 0 }));
  while (stack.length > 0 && lines.length < budget) {
    const next = stack.pop();
    if (next === undefined) break;
    lines.push(`${"  ".repeat(next.depth)}${describe(next.node)}`);
    const children = next.node.elements("AXChildren");
    for (const child of children.toReversed()) stack.push({ node: child, depth: next.depth + 1 });
  }
  if (stack.length > 0) lines.push(`… stopped after ${budget} nodes`);
  return lines;
}

async function main(argv: readonly string[]): Promise<number> {
  const out = argv[0] ?? `kakao-ax-dump-${new Date().toISOString().replaceAll(":", "-")}.txt`;
  const session = new KakaoSession(liveDeps(process.cwd()));
  try {
    const { app } = await session.connect();
    const lines = dumpTree(session.windows.all(app));
    await Bun.write(out, `${lines.join("\n")}\n`);
    console.log(`wrote ${lines.length} lines to ${out}`);
    return 0;
  } catch (error) {
    if (error instanceof AdapterError) {
      console.error(`kakao:dump: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
