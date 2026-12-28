import { decryptChromiumBlob } from "../../auth/app-import/cookies.ts";
import {
  AppImportError,
  importAdapterError,
  KEYCHAIN_EXPLAIN,
} from "../../auth/app-import/errors.ts";
import { safeStorageKey } from "../../auth/app-import/keychain.ts";
import { readLevelDbText } from "../../auth/app-import/leveldb.ts";
import { type AppStore, discordStores } from "../../auth/app-import/stores.ts";
import { systemImport, type ImportSystem } from "../../auth/app-import/system.ts";
import type { Credentials, LoginContext, LoginMethod } from "../../core/adapter.ts";
import { QR_NOTICE } from "./qr-login.ts";

/** The local-storage key Discord wraps an encrypted token with before the base64 blob. */
const ENCRYPTED_PREFIX = "dQw4w9WgXcQ:";
const ENCRYPTED_SCAN = /dQw4w9WgXcQ:[A-Za-z0-9+/=]+/g;
/** A Discord user/bot token (two dots) and the MFA form, as they appear in local storage. */
const TOKEN_SCAN = /[\w-]{24,38}\.[\w-]{6}\.[\w-]{25,110}/g;
const MFA_SCAN = /mfa\.[\w-]{84,}/g;
const TOKEN_SHAPE = /^(?:mfa\.[\w-]{84,}|[\w-]{24,38}\.[\w-]{6}\.[\w-]{25,110})$/;

/** The login methods suggested when an import cannot produce a token. */
const FALLBACK_METHODS = "QR·직접 입력";

/** Whether a string is shaped like a Discord token (used after decryption to reject noise). */
export function isDiscordToken(value: string): boolean {
  return TOKEN_SHAPE.test(value);
}

export interface DiscordTokenMaterial {
  readonly store: AppStore;
  readonly plaintext: readonly string[];
  readonly encrypted: readonly string[];
}

/** The first signed-in store holding token material: plaintext tokens or encrypted blobs. */
export function discordTokenMaterial(sys: ImportSystem): DiscordTokenMaterial | undefined {
  for (const store of discordStores(sys)) {
    const text = store.leveldbDirs.map((dir) => readLevelDbText(sys, dir)).join("\n");
    const plaintext = [
      ...new Set([...(text.match(TOKEN_SCAN) ?? []), ...(text.match(MFA_SCAN) ?? [])]),
    ];
    const encrypted = [...new Set(text.match(ENCRYPTED_SCAN) ?? [])];
    if (plaintext.length > 0 || encrypted.length > 0) return { store, plaintext, encrypted };
  }
  return undefined;
}

/** The first encrypted blob that decrypts, under `key`, to something shaped like a token. */
export function decryptDiscordToken(encrypted: readonly string[], key: Buffer): string | undefined {
  for (const blob of encrypted) {
    const bytes = Buffer.from(blob.slice(ENCRYPTED_PREFIX.length), "base64");
    const token = decryptChromiumBlob(bytes, key)?.toString("utf8");
    if (token !== undefined && isDiscordToken(token)) return token;
  }
  return undefined;
}

/**
 * Imports the Discord user token from the signed-in Discord desktop app or a Chromium browser on
 * this Mac. A plaintext token needs no keychain; an encrypted one is decrypted with the store's
 * Safe Storage key (one keychain prompt). Nothing is written and no request is made; connect's
 * `GET /users/@me` does the one check. Stored exactly like the QR login (`tokenType: user`).
 */
export function discordTokenImport(importSystem?: ImportSystem): LoginMethod {
  return {
    id: "import",
    label: "맥에 로그인된 앱에서 가져오기",
    fills: ["token", "tokenType"],
    skips: [],
    provider: () => undefined,
    available: () => (importSystem ?? systemImport()).platform === "darwin",
    notice: () => `${QR_NOTICE}\n\n${KEYCHAIN_EXPLAIN}`,
    run: async (ctx: LoginContext): Promise<Credentials> => {
      const sys = importSystem ?? systemImport();
      if (sys.platform !== "darwin") {
        throw importAdapterError(
          new AppImportError("unsupported", "not macOS"),
          "디코",
          FALLBACK_METHODS,
        );
      }
      const material = discordTokenMaterial(sys);
      if (material === undefined) {
        throw importAdapterError(
          new AppImportError("no-login", "no token"),
          "디코",
          FALLBACK_METHODS,
        );
      }
      try {
        const [plain] = material.plaintext;
        if (plain !== undefined) return { token: plain, tokenType: "user" };
        ctx.show({ kind: "text", text: `${material.store.label}에서 로그인을 가져오는 중이에요` });
        const key = safeStorageKey(sys, material.store.keychainService);
        const token = decryptDiscordToken(material.encrypted, key);
        if (token === undefined) throw new AppImportError("no-login", "no valid token");
        return { token, tokenType: "user" };
      } catch (error) {
        if (error instanceof AppImportError)
          throw importAdapterError(error, "디코", FALLBACK_METHODS);
        throw error;
      }
    },
  };
}
