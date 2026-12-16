import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HEADER = [0x04, 0x0b, ...new TextEncoder().encode("streamtyped"), 0x81, 0xe8, 0x03];

function lengthPrefix(byteLength: number): number[] {
  if (byteLength < 0x80) return [byteLength];
  if (byteLength <= 0xffff) return [0x81, byteLength & 0xff, byteLength >> 8];
  return [0x82, ...new Uint8Array(new Uint32Array([byteLength]).buffer)];
}

function classEntry(name: string, version: number): number[] {
  const bytes = new TextEncoder().encode(name);
  return [0x84, 0x84, bytes.length, ...bytes, version];
}

/** An `attributedBody` blob laid out the way Messages writes one. */
export function attributedBody(text: string): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  return new Uint8Array([
    ...HEADER,
    ...[0x84, 0x01, 0x40],
    ...classEntry("NSMutableAttributedString", 0),
    ...classEntry("NSAttributedString", 0),
    ...classEntry("NSObject", 0),
    0x85,
    0x92,
    ...classEntry("NSMutableString", 1),
    ...classEntry("NSString", 1),
    0x95,
    ...[0x84, 0x01, 0x2b],
    ...lengthPrefix(utf8.length),
    ...utf8,
    0x86,
    ...[0x84, 0x02, 0x69, 0x49, 0x01, utf8.length & 0x7f, 0x86],
  ]);
}

const CHAT_SCHEMA = `
  CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL,
    style INTEGER, chat_identifier TEXT, service_name TEXT, display_name TEXT);
  CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, service TEXT NOT NULL);
  CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER, UNIQUE(chat_id, handle_id));
  CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT UNIQUE NOT NULL,
    text TEXT, attributedBody BLOB, handle_id INTEGER DEFAULT 0, service TEXT,
    date INTEGER, is_from_me INTEGER DEFAULT 0, is_read INTEGER DEFAULT 0);
  CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0,
    PRIMARY KEY (chat_id, message_id));`;

const CONTACTS_SCHEMA = `
  CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME VARCHAR, ZLASTNAME VARCHAR,
    ZNICKNAME VARCHAR, ZORGANIZATION VARCHAR);
  CREATE TABLE ZABCDPHONENUMBER (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZFULLNUMBER VARCHAR);
  CREATE TABLE ZABCDEMAILADDRESS (Z_PK INTEGER PRIMARY KEY, ZOWNER INTEGER, ZADDRESS VARCHAR);`;

export interface FixtureMessage {
  readonly chat: string;
  readonly text?: string;
  readonly body?: Uint8Array;
  readonly handle?: string;
  readonly fromMe?: boolean;
  readonly read?: boolean;
  readonly date: number;
}

export class ChatDbFixture {
  readonly path: string;
  readonly #db: Database;

  constructor(dir: string) {
    this.path = join(dir, "chat.db");
    this.#db = new Database(this.path, { create: true });
    this.#db.run(CHAT_SCHEMA);
  }

  chat(guid: string, handles: readonly string[], displayName: string | null = null): void {
    const identifier = guid.split(";").at(-1) ?? guid;
    const chat = this.#db
      .query<{ ROWID: number }, [string, string, string | null]>(
        "INSERT INTO chat (guid, chat_identifier, display_name) VALUES (?, ?, ?) RETURNING ROWID",
      )
      .get(guid, identifier, displayName);
    for (const handle of handles) {
      const handleRow = this.#handle(handle);
      this.#db.run("INSERT INTO chat_handle_join VALUES (?, ?)", [chat?.ROWID ?? 0, handleRow]);
    }
  }

  message(m: FixtureMessage): number {
    const chat = this.#db
      .query<{ ROWID: number }, [string]>("SELECT ROWID FROM chat WHERE guid = ?")
      .get(m.chat);
    const handle = m.handle === undefined ? 0 : this.#handle(m.handle);
    const row = this.#db
      .query<
        { ROWID: number },
        [string, string | null, Uint8Array | null, number, number, number, number]
      >(
        `INSERT INTO message (guid, text, attributedBody, handle_id, date, is_from_me, is_read)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ROWID`,
      )
      .get(
        crypto.randomUUID(),
        m.text ?? null,
        m.body ?? null,
        handle,
        m.date,
        m.fromMe ? 1 : 0,
        m.read === false ? 0 : 1,
      );
    const rowid = row?.ROWID ?? 0;
    this.#db.run("INSERT INTO chat_message_join VALUES (?, ?, ?)", [
      chat?.ROWID ?? 0,
      rowid,
      m.date,
    ]);
    return rowid;
  }

  #handle(id: string): number {
    const existing = this.#db
      .query<{ ROWID: number }, [string]>("SELECT ROWID FROM handle WHERE id = ?")
      .get(id);
    if (existing !== null) return existing.ROWID;
    return (
      this.#db
        .query<{ ROWID: number }, [string]>(
          "INSERT INTO handle (id, service) VALUES (?, 'iMessage') RETURNING ROWID",
        )
        .get(id)?.ROWID ?? 0
    );
  }

  close(): void {
    this.#db.close();
  }
}

export interface FixturePerson {
  readonly first?: string;
  readonly last?: string;
  readonly phones?: readonly string[];
  readonly emails?: readonly string[];
}

export function contactsDb(path: string, people: readonly FixturePerson[]): void {
  const db = new Database(path, { create: true });
  db.run(CONTACTS_SCHEMA);
  people.forEach((person, index) => {
    const pk = index + 1;
    db.run("INSERT INTO ZABCDRECORD (Z_PK, ZFIRSTNAME, ZLASTNAME) VALUES (?, ?, ?)", [
      pk,
      person.first ?? null,
      person.last ?? null,
    ]);
    for (const phone of person.phones ?? [])
      db.run("INSERT INTO ZABCDPHONENUMBER (ZOWNER, ZFULLNUMBER) VALUES (?, ?)", [pk, phone]);
    for (const email of person.emails ?? [])
      db.run("INSERT INTO ZABCDEMAILADDRESS (ZOWNER, ZADDRESS) VALUES (?, ?)", [pk, email]);
  });
  db.close();
}

export function tempDir(): { readonly path: string; remove(): void } {
  const path = mkdtempSync(join(tmpdir(), "termsg-imessage-"));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
}

/** Nanoseconds since 2001-01-01 for an ISO instant, as Messages stores `date`. */
export function appleNanos(iso: string): number {
  return (Date.parse(iso) - Date.UTC(2001, 0, 1)) * 1e6;
}
