import { join } from "node:path";
import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";

/**
 * The mobile request profile termsg presents to Instagram. Everything the owner's
 * live test may need to adjust lives here.
 */
export const IG_PROFILE = {
  origin: "https://i.instagram.com",
  userAgent:
    "Instagram 361.0.0.46.88 Android (34/14; 420dpi; 1080x2400; samsung; SM-S918B; dm3q; qcom; en_US; 674675155)",
  appId: "567067343352427",
  capabilities: "3brTv10=",
  connectionType: "WIFI",
} as const;

export interface IgCookies {
  readonly sessionid: string;
  readonly csrftoken: string;
  readonly dsUserId: string;
}

function cookieValue(credentials: Credentials, key: string): string {
  const value = credentials[key]?.trim() ?? "";
  if (value === "") throw new AdapterError("auth", `the Instagram ${key} cookie is missing`);
  if (/[\s;,"]/.test(value)) {
    throw new AdapterError("auth", `the Instagram ${key} cookie must be the bare cookie value`);
  }
  return value;
}

export function igCookies(credentials: Credentials): IgCookies {
  const dsUserId = cookieValue(credentials, "ds_user_id");
  if (!/^\d+$/.test(dsUserId)) {
    throw new AdapterError("auth", "the Instagram ds_user_id cookie must be a number");
  }
  return {
    sessionid: cookieValue(credentials, "sessionid"),
    csrftoken: cookieValue(credentials, "csrftoken"),
    dsUserId,
  };
}

export function profileHeaders(cookies: IgCookies): Readonly<Record<string, string>> {
  return {
    "User-Agent": IG_PROFILE.userAgent,
    "X-IG-App-ID": IG_PROFILE.appId,
    "X-IG-Capabilities": IG_PROFILE.capabilities,
    "X-IG-Connection-Type": IG_PROFILE.connectionType,
    "X-CSRFToken": cookies.csrftoken,
    Cookie: `sessionid=${cookies.sessionid}; csrftoken=${cookies.csrftoken}; ds_user_id=${cookies.dsUserId}`,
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
