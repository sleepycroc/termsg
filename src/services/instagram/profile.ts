import { join } from "node:path";
import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { DEVICE_COOKIES, parseDeviceCookies, type DeviceCookies } from "./device.ts";
import {
  parseClientHints,
  parseHeaderValues,
  type ClientHints,
  type HeaderValues,
} from "./web/browser-headers.ts";
import { jarHeader, parseJar, type CookieJar } from "./web/cookie-jar.ts";

/**
 * The mobile request profile termsg presents to Instagram for typed cookies. Everything the
 * owner's live test may need to adjust lives here.
 */
export const IG_PROFILE = {
  origin: "https://i.instagram.com",
  userAgent:
    "Instagram 361.0.0.46.88 Android (34/14; 420dpi; 1080x2400; samsung; SM-S918B; dm3q; qcom; en_US; 674675155)",
  appId: "567067343352427",
  capabilities: "3brTv10=",
  connectionType: "WIFI",
} as const;

/**
 * Which API a session talks to: `web` (GraphQL on www) for a browser login's session, else
 * `mobile` (Direct v2 REST on the mobile host).
 */
export type IgProfile = "web" | "mobile";

/** The session cookies, the jar every request sends, and the UA and client hints requests present. */
export interface IgSession {
  readonly sessionid: string;
  readonly csrftoken: string;
  readonly dsUserId: string;
  /** The device cookies among `jar`. */
  readonly device: DeviceCookies;
  /**
   * The browser login's `cookieJar` with the session cookies as stored; for older credentials
   * and manual entry, the session cookies and then `deviceCookies`.
   */
  readonly jar: CookieJar;
  readonly userAgent: string;
  readonly hints: ClientHints | undefined;
  /** The login browser's own `accept` and `accept-language` (#97); none before #97. */
  readonly values: HeaderValues | undefined;
  readonly profile: IgProfile;
}

export const deviceOf = (jar: CookieJar): DeviceCookies =>
  Object.fromEntries(
    DEVICE_COOKIES.flatMap((name): [string, string][] => {
      const value = jar[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );

function cookieValue(credentials: Credentials, key: string): string {
  const value = credentials[key]?.trim() ?? "";
  if (value === "") throw new AdapterError("auth", `the Instagram ${key} cookie is missing`);
  if (/[\s;,"]/.test(value)) {
    throw new AdapterError("auth", `the Instagram ${key} cookie must be the bare cookie value`);
  }
  return value;
}

/** The stored UA of the browser that logged in; one with a line break counts as none. */
function storedUserAgent(credentials: Credentials): string | undefined {
  const stored = credentials["userAgent"]?.trim() ?? "";
  return stored === "" || /[\r\n]/.test(stored) ? undefined : stored;
}

export function igSession(credentials: Credentials): IgSession {
  const dsUserId = cookieValue(credentials, "ds_user_id");
  if (!/^\d+$/.test(dsUserId)) {
    throw new AdapterError("auth", "the Instagram ds_user_id cookie must be a number");
  }
  const stored = storedUserAgent(credentials);
  const sessionid = cookieValue(credentials, "sessionid");
  const csrftoken = cookieValue(credentials, "csrftoken");
  const own = { sessionid, csrftoken, ds_user_id: dsUserId };
  const browserJar = parseJar(credentials["cookieJar"]);
  const jar =
    browserJar === undefined
      ? { ...own, ...parseDeviceCookies(credentials["deviceCookies"]) }
      : { ...browserJar, ...own };
  return {
    sessionid,
    csrftoken,
    dsUserId,
    device: deviceOf(jar),
    jar,
    userAgent: stored ?? IG_PROFILE.userAgent,
    hints: parseClientHints(credentials["clientHints"]),
    values: parseHeaderValues(credentials["headerValues"]),
    profile: stored === undefined || stored.startsWith("Instagram ") ? "mobile" : "web",
  };
}

/** The jar as one `Cookie` header value. */
export const cookieHeader = (session: IgSession): string => jarHeader(session.jar);

/** The mobile profile's headers. */
export function profileHeaders(session: IgSession): Readonly<Record<string, string>> {
  return {
    "User-Agent": session.userAgent,
    "X-IG-App-ID": IG_PROFILE.appId,
    "X-IG-Capabilities": IG_PROFILE.capabilities,
    "X-IG-Connection-Type": IG_PROFILE.connectionType,
    "X-CSRFToken": session.csrftoken,
    Cookie: cookieHeader(session),
  };
}

const UUID_FILE = "device-uuid";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The stable per-install `_uuid`, created on first use and kept in `stateDir`. */
export async function installUuid(stateDir: string): Promise<string> {
  const file = Bun.file(join(stateDir, UUID_FILE));
  if (await file.exists()) {
    const stored = (await file.text()).trim();
    if (UUID_PATTERN.test(stored)) return stored;
  }
  const fresh = crypto.randomUUID();
  await Bun.write(file, `${fresh}\n`);
  return fresh;
}
