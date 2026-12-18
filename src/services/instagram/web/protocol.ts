/**
 * The web app's GraphQL operations a browser login's session uses, and their variables. Every doc
 * id is a persisted-query hash of the current web bundle, so a web deploy can retire one; keep them
 * all here. Source: mautrix/meta `pkg/messagix/graphql/docs.go` and
 * `pkg/instameow/slidetypes/requests.go` at 3fd0a30.
 */
export interface GraphqlOperation {
  readonly name: string;
  readonly docId: string;
}

export const INBOX_QUERY = {
  name: "PolarisDirectInboxQuery",
  docId: "27262915580045003",
} as const satisfies GraphqlOperation;
export const THREAD_QUERY = {
  name: "IGDThreadDetailQuery",
  docId: "37117700834487428",
} as const satisfies GraphqlOperation;
export const MESSAGES_QUERY = {
  name: "IGDMessageListOffMsysQuery",
  docId: "27502152406082940",
} as const satisfies GraphqlOperation;
export const SEND_TEXT_MUTATION = {
  name: "IGDirectTextSendMutation",
  docId: "26911679871773184",
} as const satisfies GraphqlOperation;

export const WEB_ORIGIN = "https://www.instagram.com";
export interface WebEndpoints {
  readonly page: string;
  readonly graphql: string;
}
export const WEB_ENDPOINTS: WebEndpoints = {
  page: `${WEB_ORIGIN}/direct/inbox/`,
  graphql: `${WEB_ORIGIN}/api/graphql`,
};
/** `X-IG-App-ID` when the inbox page names none. */
export const WEB_APP_ID = "936619743392459";
export const ASBD_ID = "129477";
export const PAGE_SIZE = 20;

export type Variables = Readonly<Record<string, unknown>>;

export function inboxVariables(deviceId: string): Variables {
  return {
    device_id_for_iris_subscription: deviceId,
    __relay_internal__pv__IGDIsProfessionalAccountGKrelayprovider: false,
    __relay_internal__pv__IGDPinnedThreadsRenderEnabledGKrelayprovider: true,
    __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
    __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
    __relay_internal__pv__IGDThreadListActionsEnabledGKrelayprovider: true,
  };
}

/** `threadId` is the short thread id (`as_ig_direct_thread.id`). */
export function threadVariables(threadId: string): Variables {
  return {
    thread_fbid: threadId,
    min_uq_seq_id: null,
    __relay_internal__pv__IGDEnableOffMsysChatThemesQErelayprovider: false,
    __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: PAGE_SIZE,
    __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
  };
}

/** The page of messages older than `after`, a previous page's `end_cursor`. */
export function messagesVariables(threadId: string, after: string | null): Variables {
  return {
    id: threadId,
    first: PAGE_SIZE,
    after,
    before: null,
    last: null,
    older_than_message_id: null,
    newer_than_message_id: null,
    __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: PAGE_SIZE,
  };
}

/** Every key the web app sends is present; the unset ones are JSON `null`. */
export function sendTextVariables(threadId: string, text: string, otid: string): Variables {
  return {
    ig_thread_igid: threadId,
    recipient_igids: null,
    offline_threading_id: otid,
    text: { sensitive_string_value: text },
    send_attribution: "igd_web_chat_tab:in_thread",
    reply_to_message_id: null,
    replied_to_client_context: null,
    replied_to_item_id: null,
    mentions: null,
    mentioned_user_ids: null,
    commands: null,
    sampled: null,
    forwarded_from_thread_id: null,
    is_forwarded_from_own_message: null,
  };
}
