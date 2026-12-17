import { AdapterError } from "../../../core/errors.ts";
import { isRecord, stringField, type JsonObject } from "../wire.ts";

/** What the socket and the mailbox query need from the logged-in web inbox page's config entries. */
export interface PageConfig {
  readonly appId: string;
  readonly deviceId: string;
  /** The viewer's Meta-side id, `x-dgw-uuid` of the socket. */
  readonly viewerFbid: string;
  readonly dtsg: string;
  readonly lsd: string;
  /** `x-ig-app-id` of the web requests. */
  readonly webAppId: string | undefined;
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

export function parsePageConfig(html: string, randomId: () => string): PageConfig {
  const viewer = entry(html, "PolarisViewer")["data"];
  const found = {
    "DGWWebConfig.appId": stringField(entry(html, "DGWWebConfig"), "appId"),
    "PolarisViewer.data.fbid": isRecord(viewer) ? stringField(viewer, "fbid") : undefined,
    "DTSGInitData.token": stringField(entry(html, "DTSGInitData"), "token"),
    "LSD.token": stringField(entry(html, "LSD"), "token"),
  };
  const { "DGWWebConfig.appId": appId, "PolarisViewer.data.fbid": viewerFbid } = found;
  const { "DTSGInitData.token": dtsg, "LSD.token": lsd } = found;
  if (appId === undefined || viewerFbid === undefined || dtsg === undefined || lsd === undefined) {
    const missing = Object.entries(found).flatMap(([name, value]) =>
      value === undefined ? [name] : [],
    );
    throw new AdapterError("unavailable", `the Instagram inbox page lacks ${missing.join(", ")}`);
  }
  return {
    appId,
    deviceId: stringField(entry(html, "IGDMqttWebDeviceID"), "clientId") ?? randomId(),
    viewerFbid,
    dtsg,
    lsd,
    webAppId: stringField(entry(html, "CurrentUserInitialData"), "APP_ID"),
  };
}
