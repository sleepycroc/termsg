/** A current desktop Chrome on macOS, in Chrome's reduced User-Agent form (stable 159). */
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

/** `config.userAgent` when it is a non-empty string, else `DEFAULT_USER_AGENT`. */
export function userAgentOf(raw: unknown): string {
  return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : DEFAULT_USER_AGENT;
}
