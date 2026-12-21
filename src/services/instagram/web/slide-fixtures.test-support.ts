/** The slide JSON and inbox page the GraphQL mock answers with. */
import {
  PAGE_VERSION,
  parsePageConfig,
  provenPage,
  type StoredPage,
} from "../realtime/page-config.ts";
import { htmlScripts } from "../realtime/page-parse.ts";

type Json = Readonly<Record<string, unknown>>;

export interface MockUser {
  readonly id: string;
  readonly fbid: string;
  readonly username: string;
  readonly fullName: string;
}

export interface MockMessage {
  readonly id: string;
  readonly messageId?: string;
  readonly sender: string;
  readonly ms: number;
  readonly text?: string;
  readonly content?: Readonly<Record<string, unknown>>;
}

export interface MockThread {
  readonly id: string;
  readonly longId: string;
  readonly title?: string;
  readonly users: readonly MockUser[];
  /** Oldest first. */
  readonly messages: MockMessage[];
  readonly markedUnread?: boolean;
  /** The owner's read watermark; the last message's time when absent. */
  readonly readMs?: number;
  /** Leaves out `viewer`, so only the page names the owner's interop id. */
  readonly noViewer?: boolean;
  /** Leaves out the owner's read receipt. */
  readonly noReceipt?: boolean;
  /** Also listed in `pinned_threads_v2`, as Instagram does for a pinned thread. */
  readonly pinned?: boolean;
}

export const OWNER: MockUser = { id: "111", fbid: "9111", username: "owner.ig", fullName: "Owner" };
export const BOB: MockUser = { id: "222", fbid: "9222", username: "bob", fullName: "Bob Kim" };
export const user = (u: MockUser): Json => ({
  id: u.id,
  username: u.username,
  full_name: u.fullName,
  interop_messaging_user_fbid: u.fbid,
});
export const node = (m: MockMessage): Json => ({
  id: m.id,
  ...(m.messageId === undefined ? {} : { message_id: m.messageId }),
  sender_fbid: m.sender,
  timestamp_ms: String(m.ms),
  ...(m.text === undefined ? {} : { text_body: m.text }),
  content: m.content ?? { __typename: "SlideMessageText", text_body: m.text ?? "" },
});
export const lastMs = (t: MockThread) => t.messages.at(-1)?.ms ?? 0;

/** A newest-first page of up to `count` messages, starting `skip` from the newest. */
export function messagePage(t: MockThread, skip: number, count: number): Json {
  const newest = t.messages.toReversed();
  const slice = newest.slice(skip, skip + count);
  const more = skip + count < newest.length;
  return {
    edges: slice.map((m, at) => ({ node: node(m), cursor: `c:${skip + at + 1}` })),
    page_info: { end_cursor: more ? `c:${skip + count}` : null, has_next_page: more },
  };
}

export function thread(t: MockThread, messages: Json): Json {
  return {
    id: t.id,
    thread_fbid: t.id,
    thread_id: t.longId,
    thread_key: t.users[0]?.fbid ?? t.id,
    is_group: false,
    thread_title: t.title ?? "",
    users: t.users.map(user),
    ...(t.noViewer === true ? {} : { viewer: user(OWNER) }),
    viewer_id: OWNER.id,
    last_activity_timestamp_ms: String(lastMs(t)),
    marked_as_unread: t.markedUnread === true,
    slide_read_receipts:
      t.noReceipt === true
        ? []
        : [{ participant_fbid: OWNER.fbid, watermark_timestamp_ms: String(t.readMs ?? lastMs(t)) }],
    slide_messages: messages,
  };
}

export interface PageShape {
  /** `undefined`: the document carries no `DTSGInitData` and no `LSD`. */
  readonly tokens: { readonly dtsg: string; readonly lsd: string } | undefined;
  /** Whether it carries `PolarisViewer`; the actor ids are there either way. */
  readonly viewer: boolean;
}

/** The page's actor ids and envelope values, as `CurrentUserInitialData`, `__eqmc` and `SiteData` hold them. */
export const PAGE = {
  eimu: OWNER.fbid,
  userId: "17841400000000111",
  jazoest: "26215",
  cometReq: "7",
  hasteSession: "20442.HYP:instagram_web_pkg.2.1...0",
  pr: 2,
  spinR: 1031188457,
  spinB: "trunk",
  spinT: 1766217600,
  hsi: "7585211234567890123",
  connectionClass: "EXCELLENT",
  /**
   * `__dyn` of the page's define ids 258, 270, 317, 323, 329, 4705, 6000, 6113 and 7001 (the
   * viewerless page lacks 7001), and `__csr` of its Bootloader indexes 3, 5, 7, 9 (twice), 11 and
   * 15, worked out by hand from the envelope report's §1a and checked with a naive bit-array encoder.
   */
  dyn: "042yUbFpo04hu053E720dTw",
  dynViewerless: "042yUbFpo04hu053E72",
  csr: "f_K",
} as const;

/** The page without its `PolarisViewer` define (the decoy string is renamed too). */
const withoutViewer = (html: string) => html.replaceAll('"PolarisViewer",', '"OtherDefine",');

/** Edits of the page that each leave its actor unproven for `ds_user_id` 111. */
export const UNPROVEN_EDITS: readonly (readonly [string, (html: string) => string])[] = [
  ["PolarisViewer is another account", (html) => html.replaceAll('"id":"111"', '"id":"999"')],
  [
    "PolarisViewer is another account, as a number",
    (html) => html.replaceAll('"id":"111"', '"id":999'),
  ],
  [
    "no PolarisViewer and IG_USER_EIMU is 0",
    (html) => withoutViewer(html).replace(`"IG_USER_EIMU":"${PAGE.eimu}"`, '"IG_USER_EIMU":"0"'),
  ],
  [
    "no PolarisViewer and no IG_USER_EIMU",
    (html) => withoutViewer(html).replace(`,"IG_USER_EIMU":"${PAGE.eimu}"`, ""),
  ],
];

/** An `IG_USER_EIMU` beyond 2^53, which a plain `JSON.parse` of an unquoted number rounds. */
export const LIVE_EIMU = "17841400123456789";

/**
 * The page as a logged-in instagram.com serves it to an Instagram-only account: `USER_ID` and
 * `ACCOUNT_ID` `"0"`, `__eqmc`'s `__user=0`, and `IG_USER_EIMU` an unquoted number.
 */
export const liveShape = (html: string): string =>
  html
    .replace(`"ACCOUNT_ID":"${PAGE.userId}"`, '"ACCOUNT_ID":"0"')
    .replace(`"USER_ID":"${PAGE.userId}"`, '"USER_ID":"0"')
    .replace(/__user=\d+&/, "__user=0&")
    .replace(`"IG_USER_EIMU":"${PAGE.eimu}"`, `"IG_USER_EIMU":${LIVE_EIMU}`);

/** The config a browser login stores from the logged-in page, with these tokens. */
export function storedFixture(
  tokens: { readonly dtsg: string; readonly lsd: string },
  capturedAt: number,
): StoredPage {
  const { config } = parsePageConfig(htmlScripts(slidePage({ tokens, viewer: true })), () => "");
  const proven = config === undefined ? undefined : provenPage(config, OWNER.id);
  if (proven === undefined) throw new Error("the page fixture is unproven");
  return { ...proven, version: PAGE_VERSION, capturedAt };
}

const WEB_APP = "936619743392459";
const sjs = (body: unknown) =>
  `<script type="application/json" data-content-len="${JSON.stringify(body).length}" data-sjs>${JSON.stringify(body)}</script>`;
const handle = (...items: unknown[]) => ["ScheduledServerJS", "handle", null, items];
/** A Bootloader `rsrcMap`: with `phdOn` false every entry whose `c` is not 0 counts. */
const RESOURCES = {
  qa1: { type: "js", src: "https://static.cdninstagram.com/rsrc/qa1.js", c: 1, p: ":3,7" },
  qa2: { type: "css", src: "https://static.cdninstagram.com/rsrc/qa2.css", c: 2, p: ":11" },
  qa3: { type: "js", src: "https://static.cdninstagram.com/rsrc/qa3.js", c: 0, p: ":13" },
};

/**
 * The logged-in inbox document as Instagram's web app ships it, read from mautrix's parser: config
 * entries only inside `data-sjs` JSON scripts, under `require` → `ScheduledServerJS` `handle` →
 * `__bbox` (`require` nested once more, and `define`), one entry with non-empty deps and one with
 * id 0. A plain script earlier on holds a viewerless `PolarisViewer` string that a raw text search
 * takes first.
 */
export function slidePage(shape: PageShape): string {
  const { tokens, viewer } = shape;
  const socket = [
    ["DGWWebConfig", [], { appId: WEB_APP, appVersion: "0", dgwVersion: "2" }, 6113],
    ["IGDMqttWebDeviceID", ["MqttWebDeviceID"], { clientId: "device-qa-1" }, 6000],
    ["IGDMqttWebDeviceID", [], { clientId: "ignored-id-0" }, 0],
  ];
  const polaris = {
    data: { fbid: "17841400000000111", username: "owner.ig", id: "111" },
    id: "111",
  };
  const session = [
    ...(viewer ? [["PolarisViewer", [], polaris, 7001]] : []),
    ...(tokens === undefined
      ? []
      : [
          ["LSD", [], { token: tokens.lsd }, 323],
          ["DTSGInitData", [], { token: tokens.dtsg, async_get_token: "x" }, 258],
        ]),
  ];
  const initial = {
    ACCOUNT_ID: PAGE.userId,
    APP_ID: WEB_APP,
    USER_ID: PAGE.userId,
    NON_FACEBOOK_USER_ID: "17841400000000111",
    IG_USER_EIMU: PAGE.eimu,
  };
  const site = {
    server_revision: PAGE.spinR,
    client_revision: PAGE.spinR,
    haste_session: PAGE.hasteSession,
    pr: PAGE.pr,
    hsi: PAGE.hsi,
    __spin_r: PAGE.spinR,
    __spin_b: PAGE.spinB,
    __spin_t: PAGE.spinT,
  };
  const ajax = `/ajax/qm/?__a=1&__user=${PAGE.userId}&__comet_req=${PAGE.cometReq}&jazoest=${PAGE.jazoest}`;
  const eqmc = {
    u: ajax,
    e: PAGE.hasteSession,
    s: "q1x2:abc3de:9fgh0i",
    w: 0,
    f: tokens?.dtsg ?? "",
  };
  const connection = { connectionClass: PAGE.connectionClass };
  const decoy = '"PolarisViewer",[],{"note":"decoy"},1';
  return [
    "<!DOCTYPE html><html><head><title>Instagram</title>",
    `<script>window.__decoy='${decoy}';</script>`,
    sjs({
      require: [
        handle({ __bbox: { require: [handle(socket)], define: session } }),
        ["Bootloader", "handlePayload", [], [{ csrUpgrade: ":5,9", rsrcMap: RESOURCES }]],
      ],
    }),
    sjs({
      require: [
        handle({
          __bbox: {
            define: [
              ["CurrentUserInitialData", [], initial, 270],
              ["SiteData", [], site, 317],
              ["WebConnectionClassServerGuess", [], connection, 4705],
              ["BootloaderConfig", [], { phdOn: false }, 329],
            ],
          },
        }),
        ["Bootloader", "handlePayload", [], [{ csrUpgrade: ":9,15" }]],
      ],
    }),
    `<script type="application/json" id="__eqmc" data-processed="1">${JSON.stringify(eqmc).replaceAll("/", "\\/")}</script>`,
    "</head><body></body></html>",
  ].join("");
}
