import { Database } from "bun:sqlite";

/** Phone numbers match on their last digits so `+82 10-…` and `010-…` agree. */
const PHONE_KEY_DIGITS = 10;

export function handleKey(handle: string): string {
  if (handle.includes("@")) return handle.trim().toLowerCase();
  const digits = handle.replace(/\D/g, "");
  return digits === "" ? handle.trim().toLowerCase() : digits.slice(-PHONE_KEY_DIGITS);
}

export interface ContactBook {
  name(handle: string): string;
}

interface PersonRow {
  readonly handle: string | null;
  readonly first: string | null;
  readonly last: string | null;
  readonly nickname: string | null;
  readonly organization: string | null;
}

const HANGUL = /[\u3131-\uD79D]/;

function displayName(row: PersonRow): string | undefined {
  const first = row.first?.trim() ?? "";
  const last = row.last?.trim() ?? "";
  if (first !== "" || last !== "") {
    if (HANGUL.test(first + last)) return `${last}${first}`;
    return [first, last].filter((part) => part !== "").join(" ");
  }
  const fallback = row.nickname?.trim() || row.organization?.trim();
  return fallback === "" ? undefined : fallback;
}

const PEOPLE_SQL = `
  SELECT p.ZFULLNUMBER AS handle, r.ZFIRSTNAME AS first, r.ZLASTNAME AS last,
         r.ZNICKNAME AS nickname, r.ZORGANIZATION AS organization
    FROM ZABCDPHONENUMBER p JOIN ZABCDRECORD r ON r.Z_PK = p.ZOWNER
  UNION ALL
  SELECT e.ZADDRESS, r.ZFIRSTNAME, r.ZLASTNAME, r.ZNICKNAME, r.ZORGANIZATION
    FROM ZABCDEMAILADDRESS e JOIN ZABCDRECORD r ON r.Z_PK = e.ZOWNER`;

function readPeople(path: string): PersonRow[] {
  const db = new Database(path, { readonly: true });
  try {
    return db.query<PersonRow, []>(PEOPLE_SQL).all();
  } finally {
    db.close();
  }
}

/**
 * Reads every AddressBook database it can. A database that cannot be read is
 * reported through `onError` and skipped, so names fall back to raw handles.
 */
export function loadContacts(
  paths: readonly string[],
  onError: (path: string, error: unknown) => void,
): ContactBook {
  const names = new Map<string, string>();
  for (const path of paths) {
    let rows: PersonRow[];
    try {
      rows = readPeople(path);
    } catch (error) {
      onError(path, error);
      continue;
    }
    for (const row of rows) {
      const name = displayName(row);
      if (row.handle === null || name === undefined) continue;
      const key = handleKey(row.handle);
      if (!names.has(key)) names.set(key, name);
    }
  }
  return { name: (handle) => names.get(handleKey(handle)) ?? handle };
}
