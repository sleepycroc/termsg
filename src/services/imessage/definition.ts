import { statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { AdapterContext, ServiceDefinition } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { createImessageAdapter, intervalTicker } from "./adapter.ts";
import { ChatDb } from "./chatdb.ts";
import { loadContacts } from "./contacts.ts";
import { spawnRunner } from "./send.ts";

export const FULL_DISK_ACCESS_SETTINGS =
  "System Settings > Privacy & Security > Full Disk Access (add your terminal app)";

const ADDRESS_BOOK = join(homedir(), "Library", "Application Support", "AddressBook");

function dbPathOf(ctx: AdapterContext): string {
  const custom = ctx.credentials["dbPath"]?.trim();
  return custom === undefined || custom === ""
    ? join(homedir(), "Library", "Messages", "chat.db")
    : custom;
}

function contactPaths(ctx: AdapterContext): string[] {
  const root = join(ADDRESS_BOOK, "AddressBook-v22.abcddb");
  try {
    const sources = new Bun.Glob("Sources/*/AddressBook-v22.abcddb").scanSync({
      cwd: ADDRESS_BOOK,
      onlyFiles: true,
    });
    return [root, ...[...sources].map((p) => join(ADDRESS_BOOK, p))];
  } catch (error) {
    ctx.log(`contacts sources unreadable: ${String(error)}`);
    return [root];
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** Opens chat.db, turning a missing file or a macOS privacy denial into typed errors. */
export function openChatDb(path: string): ChatDb {
  try {
    statSync(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new AdapterError("unavailable", `no Messages database at ${path}`, { cause: error });
    }
    throw new AdapterError(
      "permission",
      `cannot read ${path}; allow ${FULL_DISK_ACCESS_SETTINGS}`,
      { cause: error },
    );
  }
  try {
    return new ChatDb(path);
  } catch (error) {
    throw new AdapterError(
      "permission",
      `cannot open ${path}; allow ${FULL_DISK_ACCESS_SETTINGS}`,
      { cause: error },
    );
  }
}

export const imessageService: ServiceDefinition = {
  id: "imessage",
  credentials: [
    {
      key: "dbPath",
      label: "chat.db path",
      secret: false,
      optional: true,
      help: "Leave empty to read ~/Library/Messages/chat.db. Needs Full Disk Access.",
    },
  ],
  create(ctx) {
    return createImessageAdapter({
      db: openChatDb(dbPathOf(ctx)),
      contacts: loadContacts(contactPaths(ctx), (path, error) =>
        ctx.log(`contacts skipped ${path}: ${String(error)}`),
      ),
      run: spawnRunner,
      ticker: intervalTicker,
    });
  },
  async verify(ctx) {
    const db = openChatDb(dbPathOf(ctx));
    try {
      db.maxRowid();
    } catch (error) {
      throw new AdapterError(
        "permission",
        `cannot read chat.db; allow ${FULL_DISK_ACCESS_SETTINGS}`,
        { cause: error },
      );
    } finally {
      db.close();
    }
    return { account: `Messages on ${hostname()}` };
  },
};
