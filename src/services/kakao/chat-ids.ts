import { join } from "node:path";
import { AdapterError } from "../../core/errors.ts";
import { chatId, type ChatId } from "../../core/types.ts";

interface Entry {
  readonly id: ChatId;
  readonly title: string;
}

export interface ChatRef {
  readonly id: ChatId;
  readonly title: string;
  /** 0 for the first chat list row with this title, 1 for the second, and so on. */
  readonly occurrence: number;
  /** Another known chat has the same title, so a window's title does not tell them apart. */
  readonly shared: boolean;
}

const FILE_NAME = "chat-ids.json";

function parseEntries(raw: unknown, path: string): Entry[] {
  const chats: unknown =
    typeof raw === "object" && raw !== null ? Reflect.get(raw, "chats") : undefined;
  if (!Array.isArray(chats)) throw corrupt(path);
  return chats.map((item: unknown): Entry => {
    if (typeof item !== "object" || item === null) throw corrupt(path);
    const id: unknown = Reflect.get(item, "id");
    const title: unknown = Reflect.get(item, "title");
    if (typeof id !== "string" || id === "" || typeof title !== "string") throw corrupt(path);
    return { id: chatId(id), title };
  });
}

function corrupt(path: string): AdapterError {
  return new AdapterError("unavailable", `${path} is not a valid chat id file; delete it to reset`);
}

/**
 * Stable local chat ids. KakaoTalk exposes no room id over accessibility, so an id is
 * the room title, with ` (2)`, ` (3)` … for later rows that share a title.
 */
export class ChatIds {
  readonly #path: string;
  readonly #entries: Entry[];

  private constructor(path: string, entries: Entry[]) {
    this.#path = path;
    this.#entries = entries;
  }

  static async load(stateDir: string): Promise<ChatIds> {
    const path = join(stateDir, FILE_NAME);
    const file = Bun.file(path);
    if (!(await file.exists())) return new ChatIds(path, []);
    const text = await file.text();
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) throw corrupt(path);
      throw error;
    }
    return new ChatIds(path, parseEntries(raw, path));
  }

  /** One id per title, in list order; ids missing so far are minted and saved. */
  async assign(titles: readonly string[]): Promise<ChatId[]> {
    const seen = new Map<string, number>();
    let minted = false;
    const ids = titles.map((title) => {
      const occurrence = seen.get(title) ?? 0;
      seen.set(title, occurrence + 1);
      const existing = this.#entries.filter((entry) => entry.title === title)[occurrence];
      if (existing !== undefined) return existing.id;
      minted = true;
      const id = this.#mint(title);
      this.#entries.push({ id, title });
      return id;
    });
    if (minted)
      await Bun.write(this.#path, `${JSON.stringify({ chats: this.#entries }, null, 2)}\n`);
    return ids;
  }

  resolve(id: ChatId): ChatRef | undefined {
    const entry = this.#entries.find((candidate) => candidate.id === id);
    if (entry === undefined) return undefined;
    const sameTitle = this.#entries.filter((candidate) => candidate.title === entry.title);
    return {
      id: entry.id,
      title: entry.title,
      occurrence: sameTitle.indexOf(entry),
      shared: sameTitle.length > 1,
    };
  }

  /** The id of the only known chat with this title. */
  soleIdFor(title: string): ChatId | undefined {
    const [only, other] = this.#entries.filter((entry) => entry.title === title);
    return other === undefined ? only?.id : undefined;
  }

  #mint(title: string): ChatId {
    const used = new Set<string>(this.#entries.map((entry) => entry.id));
    if (!used.has(title) && title !== "") return chatId(title);
    let suffix = 2;
    while (used.has(`${title} (${suffix})`)) suffix += 1;
    return chatId(`${title} (${suffix})`);
  }
}
