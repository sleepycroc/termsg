import { isRecord, stringField, type JsonObject } from "../wire.ts";
import { configEntries } from "./page-parse.ts";

/**
 * What GraphQL and the socket need from the logged-in web inbox page's config entries. GraphQL
 * needs only `dtsg` and `lsd`; the socket checks for its own ids. The viewer fields are absent when
 * the page carried no viewer, which is no verdict on the session: GraphQL decides that.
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
  /** `PolarisViewer.id`, the viewer's Instagram id. */
  readonly viewerId: string | undefined;
}

/** A page config as the hidden secret `pageConfig` keeps it, with when it was read (epoch ms). */
export interface StoredPage extends PageConfig {
  readonly capturedAt: number;
}

const OPTIONAL = ["webAppId", "username", "viewerEimu", "appId", "viewerFbid", "viewerId"] as const;
const VIEWER = ["username", "viewerEimu", "viewerFbid", "viewerId"] as const;

/** The stored `pageConfig` JSON; anything else counts as none, so the page is loaded once. */
export function storedPage(text: string | undefined): StoredPage | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const json = parsed;
  const [dtsg, lsd, deviceId] = ["dtsg", "lsd", "deviceId"].map((key) => stringField(json, key));
  const { capturedAt } = json;
  if (dtsg === undefined || lsd === undefined || deviceId === undefined) return undefined;
  if (typeof capturedAt !== "number" || !Number.isFinite(capturedAt)) return undefined;
  const optional = Object.fromEntries(OPTIONAL.map((key) => [key, stringField(json, key)]));
  return {
    dtsg,
    lsd,
    deviceId,
    capturedAt,
    webAppId: optional["webAppId"],
    username: optional["username"],
    viewerEimu: optional["viewerEimu"],
    appId: optional["appId"],
    viewerFbid: optional["viewerFbid"],
    viewerId: optional["viewerId"],
  };
}

/**
 * A freshly read config over the held one: the new tokens and ids, and each viewer field the new
 * page lacks kept from the held config, as mautrix keeps its previous configs on a viewerless load
 * (`pkg/instameow/client.go:206-210`).
 */
export function mergePage(held: PageConfig | undefined, next: PageConfig): PageConfig {
  if (held === undefined) return next;
  const kept = Object.fromEntries(VIEWER.map((key) => [key, next[key] ?? held[key]]));
  return {
    ...next,
    username: kept["username"],
    viewerEimu: kept["viewerEimu"],
    viewerFbid: kept["viewerFbid"],
    viewerId: kept["viewerId"],
  };
}

/** The entries a page config reads, in the order a diagnostic lists the ones it found. */
export const PAGE_ENTRIES = [
  "PolarisViewer",
  "CurrentUserInitialData",
  "LSD",
  "DTSGInitData",
  "DTSGInitialData",
  "IGDMqttWebDeviceID",
  "DGWWebConfig",
] as const;

export interface ParsedPage {
  /** `undefined` when the page lacks `DTSGInitData.token` (or `DTSGInitialData.token`) or `LSD.token`. */
  readonly config: PageConfig | undefined;
  readonly found: readonly string[];
}

export function parsePageConfig(scripts: readonly string[], randomId: () => string): ParsedPage {
  const entries = configEntries(scripts);
  const entry = (name: string): JsonObject => {
    const value = entries.get(name);
    return isRecord(value) ? value : {};
  };
  const found = PAGE_ENTRIES.filter((name) => entries.has(name));
  const dtsg =
    stringField(entry("DTSGInitData"), "token") ?? stringField(entry("DTSGInitialData"), "token");
  const lsd = stringField(entry("LSD"), "token");
  if (dtsg === undefined || lsd === undefined) return { config: undefined, found };
  const polaris = entry("PolarisViewer");
  const viewer = isRecord(polaris["data"]) ? polaris["data"] : {};
  const user = entry("CurrentUserInitialData");
  const viewerFbid = stringField(viewer, "fbid");
  const sameViewer =
    viewerFbid !== undefined && viewerFbid === stringField(user, "NON_FACEBOOK_USER_ID");
  const config: PageConfig = {
    dtsg,
    lsd,
    deviceId: stringField(entry("IGDMqttWebDeviceID"), "clientId") ?? randomId(),
    webAppId: stringField(user, "APP_ID"),
    username: stringField(viewer, "username"),
    viewerEimu: sameViewer ? stringField(user, "IG_USER_EIMU") : undefined,
    appId: stringField(entry("DGWWebConfig"), "appId"),
    viewerFbid,
    viewerId: stringField(polaris, "id") ?? stringField(viewer, "id"),
  };
  return { config, found };
}
