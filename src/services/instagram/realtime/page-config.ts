import { AdapterError } from "../../../core/errors.ts";
import { isRecord, stringField, type JsonObject } from "../wire.ts";

/**
 * What GraphQL and the socket need from the logged-in web inbox page's config entries. GraphQL
 * needs only `dtsg` and `lsd`; the socket checks for its own ids.
 */
export interface PageConfig {
  readonly dtsg: string;
  readonly lsd: string;
  readonly deviceId: string;
  /** `x-ig-app-id` of the web requests. */
  readonly webAppId: string | undefined;
  /** `PolarisViewer.data.username`, the account name. */
  readonly username: string | undefined;
  /**
   * `CurrentUserInitialData.IG_USER_EIMU`, the viewer's interop messaging id, kept only when
   * `PolarisViewer.data.fbid` equals `NON_FACEBOOK_USER_ID` (mautrix `client.go:339-345`).
   */
  readonly viewerEimu: string | undefined;
  /** The socket's app id. */
  readonly appId: string | undefined;
  /** The viewer's Meta-side id, `x-dgw-uuid` of the socket. */
  readonly viewerFbid: string | undefined;
}

/** The JSON object that starts at `from`, read by matching braces outside strings. */
function objectAt(html: string, from: number): JsonObject | undefined {
  if (html[from] !== "{") return undefined;
  let depth = 0;
  let quoted = false;
  for (let at = from; at < html.length; at += 1) {
    const char = html[at];
    if (quoted) {
      if (char === "\\") at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && (depth -= 1) === 0) {
      try {
        const value: unknown = JSON.parse(html.slice(from, at + 1));
        return isRecord(value) ? value : undefined;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** A page config entry is written as `["<Name>",[],{...},<id>]`. */
function entry(html: string, name: string): JsonObject {
  const marker = `"${name}",[],`;
  const at = html.indexOf(marker);
  return (at < 0 ? undefined : objectAt(html, at + marker.length)) ?? {};
}

/**
 * The page's config, or `undefined` when the page has no `PolarisViewer` (`id` or `data`): Instagram
 * served it to a logged-out session.
 */
export function parsePageConfig(html: string, randomId: () => string): PageConfig | undefined {
  const polaris = entry(html, "PolarisViewer");
  const viewer = isRecord(polaris["data"]) ? polaris["data"] : undefined;
  if (viewer === undefined && stringField(polaris, "id") === undefined) return undefined;
  const found = {
    "DTSGInitData.token": stringField(entry(html, "DTSGInitData"), "token"),
    "LSD.token": stringField(entry(html, "LSD"), "token"),
  };
  const { "DTSGInitData.token": dtsg, "LSD.token": lsd } = found;
  if (dtsg === undefined || lsd === undefined) {
    const missing = Object.entries(found).flatMap(([name, value]) =>
      value === undefined ? [name] : [],
    );
    throw new AdapterError("unavailable", `the Instagram inbox page lacks ${missing.join(", ")}`);
  }
  const user = entry(html, "CurrentUserInitialData");
  const viewerFbid = viewer === undefined ? undefined : stringField(viewer, "fbid");
  const eimu = stringField(user, "IG_USER_EIMU");
  const sameViewer =
    viewerFbid !== undefined && viewerFbid === stringField(user, "NON_FACEBOOK_USER_ID");
  return {
    dtsg,
    lsd,
    deviceId: stringField(entry(html, "IGDMqttWebDeviceID"), "clientId") ?? randomId(),
    webAppId: stringField(user, "APP_ID"),
    username: viewer === undefined ? undefined : stringField(viewer, "username"),
    viewerEimu: sameViewer ? eimu : undefined,
    appId: stringField(entry(html, "DGWWebConfig"), "appId"),
    viewerFbid,
  };
}
