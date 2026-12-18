import { join } from "node:path";
import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { parseDeviceCookies, type DeviceCookies } from "./device.ts";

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

/** The web app's request profile, which a browser login's session presents with its own UA. */
export const IG_WEB_PROFILE = {
  origin: "https://www.instagram.com",
  appId: "936619743392459",
  asbdId: "129477",
} as const;

/** Which API a session talks to: `web` for a browser login's session, else `mobile`. */
export type IgProfile = "web" | "mobile";

/** The session cookies, the browser login's device cookies, and the UA requests present. */
export interface IgSession {
  readonly sessionid: string;
  readonly csrftoken: string;
  readonly dsUserId: string;
  readonly device: DeviceCookies;
  readonly userAgent: string;
  readonly profile: IgProfile;
}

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
  return {
    sessionid: cookieValue(credentials, "sessionid"),
    csrftoken: cookieValue(credentials, "csrftoken"),
    dsUserId,
    device: parseDeviceCookies(credentials["deviceCookies"]),
    userAgent: stored ?? IG_PROFILE.userAgent,
    profile: stored === undefined || stored.startsWith("Instagram ") ? "mobile" : "web",
  };
}

/** The session cookies, then the device cookies, as one `Cookie` header value. */
export function cookieHeader(session: IgSession): string {
  return [
    `sessionid=${session.sessionid}`,
    `csrftoken=${session.csrftoken}`,
    `ds_user_id=${session.dsUserId}`,
    ...Object.entries(session.device).map(([name, value]) => `${name}=${value}`),
  ].join("; ");
}

export function originOf(session: IgSession): string {
  return session.profile === "web" ? IG_WEB_PROFILE.origin : IG_PROFILE.origin;
}

/** The headers of the session's profile; `wwwClaim` is sent only on the web profile. */
export function profileHeaders(
  session: IgSession,
  wwwClaim: string,
): Readonly<Record<string, string>> {
  if (session.profile === "web") {
    const { origin } = IG_WEB_PROFILE;
    return {
      Accept: "*/*",
      "User-Agent": session.userAgent,
      "X-IG-App-ID": IG_WEB_PROFILE.appId,
      "X-ASBD-ID": IG_WEB_PROFILE.asbdId,
      "X-IG-WWW-Claim": wwwClaim,
      "X-CSRFToken": session.csrftoken,
      "X-Requested-With": "XMLHttpRequest",
      Referer: `${origin}/`,
      Origin: origin,
      "Sec-Fetch-Dest": "empty",
      "Sec-Fetch-Mode": "cors",
      "Sec-Fetch-Site": "same-origin",
      Cookie: cookieHeader(session),
    };
  }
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
