/** The slide JSON and inbox page the GraphQL mock answers with. */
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

export function slidePage(mock: {
  readonly tokens: { readonly dtsg: string; readonly lsd: string };
  readonly pageViewer: boolean;
}): string {
  const entries = [
    '["DGWWebConfig",[],{"appId":"936619743392459","appVersion":"0","dgwVersion":"2"},6113]',
    '["IGDMqttWebDeviceID",[],{"clientId":"device-qa-1"},6000]',
    ...(mock.pageViewer
      ? [
          '["PolarisViewer",[],{"data":{"fbid":"17841400000000111","username":"owner.ig"},"id":"111"},7001]',
        ]
      : []),
    `["LSD",[],{"token":"${mock.tokens.lsd}"},323]`,
    `["DTSGInitData",[],{"token":"${mock.tokens.dtsg}","async_get_token":"x"},258]`,
    '["CurrentUserInitialData",[],{"APP_ID":"936619743392459","USER_ID":"111","NON_FACEBOOK_USER_ID":"17841400000000111","IG_USER_EIMU":"9111"},270]',
  ];
  return `<!doctype html><script>require([${entries.join(",")}]);</script>`;
}
