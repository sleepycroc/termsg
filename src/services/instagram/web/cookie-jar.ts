import { cookiesNamed, type Cookie } from "../../../auth/cookie-login.ts";
import { isRecord } from "../wire.ts";

/**
 * A session's instagram.com cookies, name to value, in the order they are sent. It is the single
 * source of every request's `Cookie` header, so no name is ever sent twice.
 */
export type CookieJar = Readonly<Record<string, string>>;

const NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** A value that can go into a `Cookie` header as it is (Instagram quotes `rur`). */
export const isCookieValue = (value: string): boolean => value !== "" && !/[\s;]/.test(value);

/** The stored `cookieJar` JSON; anything else counts as no jar. */
export function parseJar(text: string | undefined): CookieJar | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const pairs = Object.entries(parsed).flatMap(([name, value]): [string, string][] =>
    typeof value === "string" && NAME.test(name) && isCookieValue(value) ? [[name, value]] : [],
  );
  return pairs.length === 0 ? undefined : Object.fromEntries(pairs);
}

export const jarHeader = (jar: CookieJar): string =>
  Object.entries(jar)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");

/** Every cookie of `domain` and its subdomains the browser holds, the last one of a name winning. */
export function jarOf(cookies: readonly Cookie[], domain: string): CookieJar {
  const names = [...new Set(cookies.map((cookie) => cookie.name))].filter((name) =>
    NAME.test(name),
  );
  return Object.fromEntries(
    names.flatMap((name): [string, string][] => {
      const value = cookiesNamed(cookies, domain, [name])?.[name];
      return value !== undefined && isCookieValue(value) ? [[name, value]] : [];
    }),
  );
}

interface SetCookie {
  readonly name: string;
  readonly value: string;
  /** Max-Age ≤ 0, or a past Expires without Max-Age. */
  readonly expired: boolean;
}

function parseSetCookie(line: string, now: number): SetCookie | undefined {
  const [pair = "", ...attributes] = line.split(";");
  const at = pair.indexOf("=");
  const name = pair.slice(0, at).trim();
  if (at <= 0 || !NAME.test(name)) return undefined;
  let maxAge: number | undefined;
  let expires: number | undefined;
  for (const attribute of attributes) {
    const eq = attribute.indexOf("=");
    const key = (eq < 0 ? attribute : attribute.slice(0, eq)).trim().toLowerCase();
    const value = eq < 0 ? "" : attribute.slice(eq + 1).trim();
    if (key === "max-age" && /^-?\d+$/.test(value)) maxAge = Number(value);
    if (key === "expires" && !Number.isNaN(Date.parse(value))) expires = Date.parse(value);
  }
  const expired = maxAge === undefined ? expires !== undefined && expires < now : maxAge <= 0;
  return { name, value: pair.slice(at + 1).trim(), expired };
}

/** Whether a `Set-Cookie` of the response deletes or empties `name`. */
export function clearsCookie(response: Response, name: string, now: number): boolean {
  return response.headers.getSetCookie().some((line) => {
    const cookie = parseSetCookie(line, now);
    return (
      cookie?.name === name && (cookie.expired || cookie.value === "" || cookie.value === '""')
    );
  });
}

/**
 * The jar with every `Set-Cookie` of the response merged in: an expired cookie is deleted, any
 * other usable value (a quoted `rur` verbatim) replaces or joins the jar. The same jar comes back
 * when nothing changed. (mautrix `pkg/messagix/cookies/cookies.go:196-221`.)
 */
export function mergeSetCookies(jar: CookieJar, response: Response, now: number): CookieJar {
  const next: Record<string, string> = { ...jar };
  let changed = false;
  for (const line of response.headers.getSetCookie()) {
    const cookie = parseSetCookie(line, now);
    if (cookie === undefined) continue;
    if (cookie.expired) {
      changed = delete next[cookie.name] || changed;
    } else if (isCookieValue(cookie.value) && next[cookie.name] !== cookie.value) {
      next[cookie.name] = cookie.value;
      changed = true;
    }
  }
  return changed ? next : jar;
}
