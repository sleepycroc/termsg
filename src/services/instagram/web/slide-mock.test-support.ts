import type { InstagramMock, RecordedRequest } from "../mock.test-support.ts";
import {
  lastMs,
  messagePage,
  OWNER,
  slidePage,
  thread,
  type MockThread,
} from "./slide-fixtures.test-support.ts";
import { actorRefused, contractGaps, NOT_LOGGED_IN } from "./slide-envelope.test-support.ts";

export {
  BOB,
  OWNER,
  type MockMessage,
  type MockThread,
  type MockUser,
} from "./slide-fixtures.test-support.ts";

export const GRAPHQL_PATH = "/api/graphql";
export const PAGE_PATH = "/direct/inbox/";

type Json = Readonly<Record<string, unknown>>;
type Reply = Response | Json;

/**
 * Instagram's web GraphQL as the mock enforces it, written from our reading of mautrix/meta (not
 * from termsg's request builders): the page's tokens, the web app id, a browser UA, a matching
 * csrf header, a known doc id under its own friendly name, and each operation's exact variables.
 * Anything else gets a GraphQL error body. Sent messages show up in later reads.
 */
export interface SlideMock {
  readonly threads: MockThread[];
  tokens: { dtsg: string; lsd: string };
  /**
   * Whether the inbox document carries `PolarisViewer` (and the viewer's `USER_ID`) to a
   * navigation-shaped request (`sec-fetch-site` set, `sec-fetch-mode: navigate`). Any other
   * request always gets the viewerless shell, as Instagram is reported to serve one.
   */
  pageViewer: boolean;
  /** Whether the inbox document carries `DTSGInitData` and `LSD`. */
  pageTokens: boolean;
  now: number;
  /**
   * Each accepted request's contract gaps: `<operation>: no <field>` for a missing field, and
   * `<operation>: <field> is not the page's` for a `__dyn` or `__csr` other than the page's.
   */
  readonly contract: string[];
  /** The next request of `name` gets `reply` instead. */
  inject(name: string, reply: Reply): void;
  names(): string[];
  variables(name: string): Json[];
}

const RELAY = "__relay_internal__pv__";
const OPERATIONS: Readonly<Record<string, { readonly docId: string; readonly keys: string }>> = {
  PolarisDirectInboxQuery: {
    docId: "27262915580045003",
    keys: `device_id_for_iris_subscription ${RELAY}IGDIsProfessionalAccountGKrelayprovider ${RELAY}IGDPinnedThreadsRenderEnabledGKrelayprovider ${RELAY}IGDMaxUnreadMessagesCountrelayprovider ${RELAY}PolarisAIGMAccountLabelEnabledrelayprovider ${RELAY}IGDThreadListActionsEnabledGKrelayprovider`,
  },
  IGDThreadDetailQuery: {
    docId: "37117700834487428",
    keys: `thread_fbid min_uq_seq_id ${RELAY}IGDEnableOffMsysChatThemesQErelayprovider ${RELAY}IGDInitialMessagePageCountrelayprovider ${RELAY}PolarisAIGMAccountLabelEnabledrelayprovider`,
  },
  IGDMessageListOffMsysQuery: {
    docId: "27502152406082940",
    keys: `id first after before last older_than_message_id newer_than_message_id ${RELAY}IGDInitialMessagePageCountrelayprovider`,
  },
  IGDirectTextSendMutation: {
    docId: "26911679871773184",
    keys: "ig_thread_igid recipient_igids offline_threading_id text send_attribution reply_to_message_id replied_to_client_context replied_to_item_id mentions mentioned_user_ids commands sampled forwarded_from_thread_id is_forwarded_from_own_message",
  },
};
const sameKeys = (vars: Json, keys: string) =>
  Object.keys(vars).toSorted().join(" ") === keys.split(" ").toSorted().join(" ");
const refusal = (why: string): Json => ({
  errors: [{ message: `mock refused: ${why}`, severity: "CRITICAL" }],
});
export function installSlideMock(mock: InstagramMock, threads: MockThread[]): SlideMock {
  const injected = new Map<string, Reply[]>();
  const graphql = () => mock.requestsTo(GRAPHQL_PATH);
  const state: SlideMock = {
    threads,
    tokens: { dtsg: "dtsg-qa", lsd: "lsd-qa" },
    pageViewer: true,
    pageTokens: true,
    now: 100_000,
    contract: [],
    inject: (name, reply) => injected.set(name, [...(injected.get(name) ?? []), reply]),
    names: () => graphql().map((r) => r.form["fb_api_req_friendly_name"] ?? ""),
    variables: (name) =>
      graphql()
        .filter((r) => r.form["fb_api_req_friendly_name"] === name)
        .map((r): Json => JSON.parse(r.form["variables"] ?? "{}")),
  };
  const byId = (id: unknown) => threads.find((t) => t.id === id);

  const answer = (name: string, vars: Json): Json => {
    switch (name) {
      case "PolarisDirectInboxQuery": {
        if (vars["device_id_for_iris_subscription"] !== "device-qa-1") return refusal("device id");
        const sorted = threads.toSorted((a, b) => lastMs(b) - lastMs(a));
        const edges = sorted.map((t) => ({
          node: { id: t.id, as_ig_direct_thread: thread(t, messagePage(t, 0, 5)) },
          cursor: t.id,
        }));
        const page_info = { end_cursor: null, has_next_page: false };
        const mailbox = { id: "mb", iris_inactive_subscription_uq_seq_id: "400" };
        const folder = { edges, page_info };
        return {
          data: {
            get_slide_mailbox_for_iris_subscription: {
              ...mailbox,
              threads_by_folder: folder,
              pinned_threads_v2: sorted
                .filter((t) => t.pinned === true)
                .map((t) => ({ id: t.id, as_ig_direct_thread: thread(t, messagePage(t, 0, 5)) })),
            },
          },
        };
      }
      case "IGDThreadDetailQuery": {
        const t = byId(vars["thread_fbid"]);
        const pageCount = vars[`${RELAY}IGDInitialMessagePageCountrelayprovider`];
        if (t === undefined || vars["min_uq_seq_id"] !== null || pageCount !== 20) {
          return { ...refusal("no such thread"), data: { get_slide_thread_nullable: null } };
        }
        return {
          data: {
            get_slide_thread_nullable: {
              id: t.id,
              as_ig_direct_thread: thread(t, messagePage(t, 0, 20)),
            },
          },
        };
      }
      case "IGDMessageListOffMsysQuery": {
        const t = byId(vars["id"]);
        const after = vars["after"];
        const nulls = ["before", "last", "older_than_message_id", "newer_than_message_id"].every(
          (k) => vars[k] === null,
        );
        const counts =
          vars["first"] === 20 && vars[`${RELAY}IGDInitialMessagePageCountrelayprovider`] === 20;
        if (t === undefined || !nulls || !counts || (after !== null && typeof after !== "string")) {
          return { ...refusal("bad message page"), data: { fetch__SlideThread: null } };
        }
        const skip = typeof after === "string" ? Number(after.slice(2)) : 0;
        return {
          data: {
            fetch__SlideThread: {
              as_ig_direct_thread: { id: t.id, slide_messages: messagePage(t, skip, 20) },
            },
          },
        };
      }
      default: {
        const t = byId(vars["ig_thread_igid"]);
        const text = vars["text"];
        const value =
          typeof text === "object" && text !== null && "sensitive_string_value" in text
            ? text.sensitive_string_value
            : undefined;
        const nullKeys = OPERATIONS["IGDirectTextSendMutation"]?.keys.split(" ").slice(5) ?? [];
        const ok =
          t !== undefined &&
          typeof value === "string" &&
          vars["recipient_igids"] === null &&
          vars["send_attribution"] === "igd_web_chat_tab:in_thread" &&
          /^\d+$/.test(String(vars["offline_threading_id"])) &&
          nullKeys.every((key) => vars[key] === null);
        if (!ok) return refusal("bad send");
        const n = t.messages.length + 1;
        const sent = {
          id: `${t.id}0${n}`,
          messageId: `mid.sent.${n}`,
          sender: OWNER.fbid,
          ms: state.now,
          text: value,
        };
        t.messages.push(sent);
        return {
          data: {
            xig_direct_text_send_with_slide_messaging_response: {
              id: sent.id,
              message_id: sent.messageId,
              timestamp_ms: String(sent.ms),
            },
          },
        };
      }
    }
  };

  const handle = (r: RecordedRequest): Reply => {
    const name = r.form["fb_api_req_friendly_name"] ?? "";
    const operation = OPERATIONS[name];
    const cookie = /(?:^|; )csrftoken=([^;]*)/.exec(r.headers.get("cookie") ?? "")?.[1];
    const fresh = r.form["fb_dtsg"] === state.tokens.dtsg && r.form["lsd"] === state.tokens.lsd;
    if (!fresh) return { error: 1357004, errorSummary: "Please reload the page" };
    if (actorRefused(r.form)) return NOT_LOGGED_IN;
    state.contract.push(...contractGaps(r.form).map((gap) => `${name}: ${gap}`));
    const checks: [boolean, string][] = [
      [r.headers.get("x-fb-lsd") === state.tokens.lsd, "x-fb-lsd"],
      [r.headers.get("x-ig-app-id") === "936619743392459", "app id"],
      [!(r.headers.get("user-agent") ?? "Instagram ").startsWith("Instagram "), "not a browser"],
      [cookie !== undefined && r.headers.get("x-csrftoken") === cookie, "csrf"],
      [operation !== undefined && r.form["doc_id"] === operation.docId, "unknown doc_id"],
      [r.headers.get("x-fb-friendly-name") === name, "friendly name header"],
    ];
    const failed = checks.find(([ok]) => !ok);
    if (failed !== undefined) return refusal(failed[1]);
    const vars: Json = JSON.parse(r.form["variables"] ?? "{}");
    if (operation === undefined || !sameKeys(vars, operation.keys)) return refusal("variable keys");
    const queued = injected.get(name)?.shift();
    if (queued !== undefined) return queued;
    return new Response(`for (;;);${JSON.stringify(answer(name, vars))}`);
  };

  mock.handle("POST", GRAPHQL_PATH, handle);
  mock.handle("GET", PAGE_PATH, (r) => {
    const navigation =
      r.headers.has("sec-fetch-site") && r.headers.get("sec-fetch-mode") === "navigate";
    const shape = {
      tokens: state.pageTokens ? state.tokens : undefined,
      viewer: state.pageViewer && navigation,
    };
    return new Response(slidePage(shape), { headers: { "content-type": "text/html" } });
  });
  return state;
}
