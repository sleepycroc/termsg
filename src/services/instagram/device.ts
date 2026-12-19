import { cookiesNamed, type Cookie, type CookieParam } from "../../auth/cookie-login.ts";
import type { Credentials } from "../../core/adapter.ts";
import { isCookieValue, parseJar } from "./web/cookie-jar.ts";
import { isRecord } from "./wire.ts";

/**
 * The optional cookies Instagram uses to recognise a device and route a session. A browser login
 * keeps the ones it finds, JSON-encoded, under the hidden secret field `deviceCookies`.
 */
export const DEVICE_COOKIES = ["mid", "ig_did", "datr", "shbid", "shbts", "rur"] as const;
/** The ones the next login sets in its fresh profile, so Instagram sees a known device. */
const PRELOADED: readonly string[] = ["mid", "ig_did", "datr"];

export type DeviceCookies = Readonly<Record<string, string>>;

/**
 * The device cookies stored under `deviceCookies`. They are optional, so a value that is not the
 * JSON a login wrote counts as none, and the next login simply stores fresh ones.
 */
export function parseDeviceCookies(text: string | undefined): DeviceCookies {
  if (text === undefined || text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const json = parsed;
  return Object.fromEntries(
    DEVICE_COOKIES.flatMap((name): [string, string][] => {
      const value = json[name];
      return typeof value === "string" && isCookieValue(value) ? [[name, value]] : [];
    }),
  );
}

export function deviceCookiesOf(cookies: readonly Cookie[], domain: string): DeviceCookies {
  return Object.fromEntries(
    DEVICE_COOKIES.flatMap((name): [string, string][] => {
      const value = cookiesNamed(cookies, domain, [name])?.[name];
      return value !== undefined && isCookieValue(value) ? [[name, value]] : [];
    }),
  );
}

/**
 * `mid`, `ig_did` and `datr` of the previous login, as cookies for the login's site: from its
 * `cookieJar`, else from the `deviceCookies` older logins stored.
 */
export function preloadCookies(
  previous: Credentials | undefined,
  login: { readonly url: string; readonly domain: string },
): readonly CookieParam[] {
  const stored =
    parseJar(previous?.["cookieJar"]) ?? parseDeviceCookies(previous?.["deviceCookies"]);
  const secure = new URL(login.url).protocol === "https:";
  return PRELOADED.flatMap((name): CookieParam[] => {
    const value = stored[name];
    return value === undefined ? [] : [{ name, value, domain: login.domain, path: "/", secure }];
  });
}
