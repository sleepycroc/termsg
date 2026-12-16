import { Database } from "bun:sqlite";

export interface ChatRow {
  readonly guid: string;
  readonly identifier: string | null;
  readonly displayName: string | null;
  /** Participant handle ids joined by U+001F. */
  readonly handles: string | null;
  readonly lastRowid: number | null;
  readonly unread: number;
}

export interface MessageRow {
  readonly rowid: number;
  readonly chatGuid: string;
  readonly text: string | null;
  readonly body: Uint8Array | null;
  readonly date: number;
  readonly fromMe: number;
  readonly handle: string | null;
}

export const HANDLE_SEPARATOR = "\u001f";

const CHATS_SQL = `
  SELECT c.guid AS guid, c.chat_identifier AS identifier, c.display_name AS displayName,
    (SELECT GROUP_CONCAT(h.id, char(31)) FROM chat_handle_join chj
       JOIN handle h ON h.ROWID = chj.handle_id WHERE chj.chat_id = c.ROWID) AS handles,
    (SELECT MAX(cmj.message_id) FROM chat_message_join cmj JOIN message m ON m.ROWID = cmj.message_id
       WHERE cmj.chat_id = c.ROWID
         AND (m.text IS NOT NULL OR m.attributedBody IS NOT NULL)) AS lastRowid,
    (SELECT COUNT(*) FROM chat_message_join cmj JOIN message m ON m.ROWID = cmj.message_id
       WHERE cmj.chat_id = c.ROWID AND m.is_read = 0 AND m.is_from_me = 0) AS unread
  FROM chat c`;

const MESSAGE_SELECT = `
  SELECT m.ROWID AS rowid, c.guid AS chatGuid, m.text AS text, m.attributedBody AS body,
         m.date AS date, m.is_from_me AS fromMe, h.id AS handle
    FROM message m
    JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
    JOIN chat c ON c.ROWID = cmj.chat_id
    LEFT JOIN handle h ON h.ROWID = m.handle_id
   WHERE (m.text IS NOT NULL OR m.attributedBody IS NOT NULL)`;

/** How many recent `text IS NULL` rows a search decodes and scans. */
export const SEARCH_BODY_WINDOW = 5000;
const SEARCH_LIMIT = 200;

export class ChatDb {
  readonly #db: Database;

  constructor(path: string) {
    this.#db = new Database(path, { readonly: true });
  }

  chats(): ChatRow[] {
    return this.#db.query<ChatRow, []>(CHATS_SQL).all();
  }

  messagesByRowid(rowids: readonly number[]): MessageRow[] {
    if (rowids.length === 0) return [];
    const marks = rowids.map(() => "?").join(", ");
    return this.#db
      .query<MessageRow, number[]>(`${MESSAGE_SELECT} AND m.ROWID IN (${marks})`)
      .all(...rowids);
  }

  /** The newest `limit` messages of a chat below `beforeRowid`, oldest first. */
  page(chatGuid: string, limit: number, beforeRowid: number): MessageRow[] {
    return this.#db
      .query<MessageRow, [string, number, number]>(
        `${MESSAGE_SELECT} AND c.guid = ? AND m.ROWID < ? ORDER BY m.ROWID DESC LIMIT ?`,
      )
      .all(chatGuid, beforeRowid, limit)
      .toReversed();
  }

  maxRowid(): number {
    return (
      this.#db.query<{ max: number | null }, []>("SELECT MAX(ROWID) AS max FROM message").get()
        ?.max ?? 0
    );
  }

  after(rowid: number): MessageRow[] {
    return this.#db
      .query<MessageRow, [number]>(`${MESSAGE_SELECT} AND m.ROWID > ? ORDER BY m.ROWID`)
      .all(rowid);
  }

  searchText(query: string): MessageRow[] {
    const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.#db
      .query<MessageRow, [string, number]>(
        `${MESSAGE_SELECT} AND m.text LIKE ? ESCAPE '\\' ORDER BY m.ROWID DESC LIMIT ?`,
      )
      .all(pattern, SEARCH_LIMIT);
  }

  bodyOnly(): MessageRow[] {
    return this.#db
      .query<MessageRow, [number]>(
        `${MESSAGE_SELECT} AND m.text IS NULL ORDER BY m.ROWID DESC LIMIT ?`,
      )
      .all(SEARCH_BODY_WINDOW);
  }

  close(): void {
    this.#db.close();
  }
}
