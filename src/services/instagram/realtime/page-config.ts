import { idField, isRecord, stringField, type JsonObject } from "../wire.ts";
import { pageBitmaps } from "./page-bitmaps.ts";
import { configEntries, type PageScripts } from "./page-parse.ts";

/** The `pageConfig` shape this code stores; any other (or none) makes the session load the page. */
export const PAGE_VERSION = 3;

/**
 * What GraphQL and the socket need from the logged-in web inbox page: its config entries and its
 * `<script id="__eqmc">`. The viewer fields are absent when the page carried no viewer, which is no
 * verdict on the session: GraphQL decides that. The envelope fields are sent only when present.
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
  /** `CurrentUserInitialData.IG_USER_EIMU` without the viewer guard: GraphQL's `av`. */
  readonly actorEimu: string | undefined;
  /** `CurrentUserInitialData.USER_ID`, else `ACCOUNT_ID`; `"0"` on a logged-out page. */
  readonly userId: string | undefined;
  /** The `__user` query parameter of `__eqmc`'s `u` URL: GraphQL's `__user`. */
  readonly eqmcUser: string | undefined;
  /** `jazoest` and `__comet_req` of the same URL (mautrix `httpclient/modules.go:28-39`). */
  readonly jazoest: string | undefined;
  readonly cometReq: string | undefined;
  /** `SiteData`: `haste_session`, `pr` as `dpr`, `__spin_r`, `__spin_b`, `__spin_t` and `hsi`. */
  readonly hasteSession: string | undefined;
  readonly dpr: string | undefined;
  readonly spinR: string | undefined;
  readonly spinB: string | undefined;
  readonly spinT: string | undefined;
  readonly hsi: string | undefined;
  /** `WebConnectionClassServerGuess.connectionClass`. */
  readonly connectionClass: string | undefined;
  /** The page's compressed define-id and Bootloader-resource bitmaps (`pageBitmaps`). */
  readonly dyn: string | undefined;
  readonly csr: string | undefined;
}

/** A page whose tokens belong to the session: it names the session's actor (see `provenPage`). */
export type ProvenPage = PageConfig;

/** A page config as the hidden secret `pageConfig` keeps it, with when it was read (epoch ms). */
export interface StoredPage extends ProvenPage {
  readonly version: typeof PAGE_VERSION;
  readonly capturedAt: number;
  /**
   * Whether the login browser's own first GraphQL request from this page sent the same `__dyn` /
   * `__csr`; absent when the login saw no such request, and on every config loaded later.
   */
  readonly dynEqual?: boolean;
  readonly csrEqual?: boolean;
}

const VIEWER = ["username", "viewerEimu", "viewerFbid", "viewerId"] as const;
const named = (value: string | undefined): value is string => value !== undefined && value !== "0";

/**
 * `config` when its tokens can be the session's: a `PolarisViewer.id`, when present, is
 * `ds_user_id`, and the page names the actor, by `IG_USER_EIMU` set and not zero (what the web
 * client sends as `av`) or by that viewer. A page without a viewer is not unproven by that alone.
 * `USER_ID`/`ACCOUNT_ID` and `__eqmc`'s `__user` prove nothing: a logged-in instagram.com page
 * carries `"USER_ID":"0"` and `__user=0`, and mautrix reads `USER_ID` 0 as logged out only on
 * Messenger, never on Instagram.
 */
export function provenPage(config: PageConfig, dsUserId: string): ProvenPage | undefined {
  const { actorEimu, viewerId } = config;
  if (viewerId !== undefined && viewerId !== dsUserId) return undefined;
  return named(actorEimu) || viewerId !== undefined ? config : undefined;
}

const state = (value: string | undefined): string =>
  value === undefined ? "none" : value === "0" ? "0" : "set";

/**
 * Why `provenPage` refused `config`, with no id value: the viewer (`none`, `same` or `other` than
 * `ds_user_id`) and whether `IG_USER_EIMU`, `USER_ID` and `__eqmc`'s `__user` are `none`, `0` or
 * `set`. Safe for a failure's message.
 */
export function actorText(config: PageConfig, dsUserId: string): string {
  const { viewerId } = config;
  const viewer = viewerId === undefined ? "none" : viewerId === dsUserId ? "same" : "other";
  return [
    `viewer ${viewer}`,
    `IG_USER_EIMU ${state(config.actorEimu)}`,
    `USER_ID ${state(config.userId)}`,
    `__user ${state(config.eqmcUser)}`,
  ].join("; ");
}

/** The stored `pageConfig` JSON when it is this version's and proven for `dsUserId`; else none. */
export function storedPage(text: string | undefined, dsUserId: string): StoredPage | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || parsed["version"] !== PAGE_VERSION) return undefined;
  const json = parsed;
  const field = (key: keyof PageConfig) => stringField(json, key);
  const [dtsg, lsd, deviceId] = [field("dtsg"), field("lsd"), field("deviceId")];
  const { capturedAt } = json;
  if (dtsg === undefined || lsd === undefined || deviceId === undefined) return undefined;
  if (typeof capturedAt !== "number" || !Number.isFinite(capturedAt)) return undefined;
  const proven = provenPage(
    {
      dtsg,
      lsd,
      deviceId,
      webAppId: field("webAppId"),
      username: field("username"),
      viewerEimu: field("viewerEimu"),
      appId: field("appId"),
      viewerFbid: field("viewerFbid"),
      viewerId: field("viewerId"),
      actorEimu: field("actorEimu"),
      userId: field("userId"),
      eqmcUser: field("eqmcUser"),
      jazoest: field("jazoest"),
      cometReq: field("cometReq"),
      hasteSession: field("hasteSession"),
      dpr: field("dpr"),
      spinR: field("spinR"),
      spinB: field("spinB"),
      spinT: field("spinT"),
      hsi: field("hsi"),
      connectionClass: field("connectionClass"),
      dyn: field("dyn"),
      csr: field("csr"),
    },
    dsUserId,
  );
  if (proven === undefined) return undefined;
  const flags = Object.fromEntries(
    ["dynEqual", "csrEqual"].flatMap((key) =>
      typeof json[key] === "boolean" ? [[key, json[key]]] : [],
    ),
  );
  return { ...proven, ...flags, version: PAGE_VERSION, capturedAt };
}

/**
 * A freshly read config over the held one: the new tokens and ids, and each viewer field the new
 * page lacks kept from the held config, as mautrix keeps its previous configs on a viewerless load
 * (`pkg/instameow/client.go:206-210`).
 */
export function mergePage<P extends PageConfig>(held: PageConfig | undefined, next: P): P {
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
  "SiteData",
  "WebConnectionClassServerGuess",
] as const;

export interface ParsedPage {
  /** `undefined` when the page lacks `DTSGInitData.token` (or `DTSGInitialData.token`) or `LSD.token`. */
  readonly config: PageConfig | undefined;
  readonly found: readonly string[];
}

/** The query of `__eqmc`'s `u` (an ajax URL); empty when the script or its URL is missing. */
function eqmcQuery(text: string | undefined): URLSearchParams {
  if (text === undefined) return new URLSearchParams();
  try {
    const parsed: unknown = JSON.parse(text);
    const url = isRecord(parsed) ? stringField(parsed, "u") : undefined;
    return url === undefined
      ? new URLSearchParams()
      : new URL(url, "https://www.instagram.com").searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/** `SiteData.pr` with at most 4 significant digits, as mautrix formats it (`http.go:364`). */
const dprOf = (pr: unknown): string | undefined =>
  typeof pr === "number" && Number.isFinite(pr) && pr > 0
    ? String(Number(pr.toPrecision(4)))
    : undefined;

export function parsePageConfig(
  scripts: Pick<PageScripts, "json" | "eqmc">,
  randomId: () => string,
): ParsedPage {
  const entries = configEntries(scripts.json);
  const entry = (name: string): JsonObject => {
    const value = entries.get(name);
    return isRecord(value) ? value : {};
  };
  const found = [
    ...PAGE_ENTRIES.filter((name) => entries.has(name)),
    ...(scripts.eqmc === undefined ? [] : ["__eqmc"]),
  ];
  const dtsg =
    stringField(entry("DTSGInitData"), "token") ?? stringField(entry("DTSGInitialData"), "token");
  const lsd = stringField(entry("LSD"), "token");
  if (dtsg === undefined || lsd === undefined) return { config: undefined, found };
  const polaris = entry("PolarisViewer");
  const viewer = isRecord(polaris["data"]) ? polaris["data"] : {};
  const user = entry("CurrentUserInitialData");
  const site = entry("SiteData");
  const query = eqmcQuery(scripts.eqmc);
  const param = (key: string) => query.get(key) || undefined;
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
    actorEimu: idField(user, "IG_USER_EIMU"),
    userId: idField(user, "USER_ID") ?? idField(user, "ACCOUNT_ID"),
    eqmcUser: param("__user"),
    jazoest: param("jazoest"),
    cometReq: param("__comet_req"),
    hasteSession: stringField(site, "haste_session"),
    dpr: dprOf(site["pr"]),
    spinR: idField(site, "__spin_r"),
    spinB: stringField(site, "__spin_b"),
    spinT: idField(site, "__spin_t"),
    hsi: idField(site, "hsi") ?? stringField(site, "hsi"),
    connectionClass: stringField(entry("WebConnectionClassServerGuess"), "connectionClass"),
    ...pageBitmaps(scripts.json),
  };
  return { config, found };
}
