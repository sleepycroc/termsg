import { AdapterError } from "../../../core/errors.ts";
import type { Fetch } from "../api.ts";
import { cookieHeader, type IgSession } from "../profile.ts";
import { isRecord } from "../wire.ts";
import type { PageConfig } from "./page-config.ts";

const INBOX_QUERY = { name: "PolarisDirectInboxQuery", docId: "27262915580045003" } as const;
const ANTI_JSON_PREFIX = "for (;;);";

function variables(deviceId: string): string {
  return JSON.stringify({
    device_id_for_iris_subscription: deviceId,
    __relay_internal__pv__IGDIsProfessionalAccountGKrelayprovider: false,
    __relay_internal__pv__IGDPinnedThreadsRenderEnabledGKrelayprovider: true,
    __relay_internal__pv__IGDMaxUnreadMessagesCountrelayprovider: 5,
    __relay_internal__pv__PolarisAIGMAccountLabelEnabledrelayprovider: false,
    __relay_internal__pv__IGDThreadListActionsEnabledGKrelayprovider: true,
  });
}

/**
 * The mailbox's current sequence id, which the socket subscribes from. Asked once per (re)connect
 * that has no newer id from the socket itself.
 */
export async function fetchSeqId(
  url: string,
  session: IgSession,
  page: PageConfig,
  fetcher: Fetch,
): Promise<bigint> {
  const form = new URLSearchParams({
    __a: "1",
    __d: "www",
    __user: session.dsUserId,
    fb_dtsg: page.dtsg,
    lsd: page.lsd,
    fb_api_caller_class: "RelayModern",
    fb_api_req_friendly_name: INBOX_QUERY.name,
    variables: variables(page.deviceId),
    server_timestamps: "true",
    doc_id: INBOX_QUERY.docId,
  });
  const response = await fetcher(
    new Request(url, {
      method: "POST",
      body: form,
      redirect: "manual",
      headers: {
        Cookie: cookieHeader(session),
        "User-Agent": session.userAgent,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": session.csrftoken,
        "X-FB-LSD": page.lsd,
        "X-FB-Friendly-Name": INBOX_QUERY.name,
        ...(page.webAppId === undefined ? {} : { "X-IG-App-ID": page.webAppId }),
      },
      signal: AbortSignal.timeout(20_000),
    }),
  );
  if (response.status === 401)
    throw new AdapterError("auth", "the Instagram mailbox query answered 401");
  if (!response.ok) {
    throw new AdapterError(
      "network",
      `the Instagram mailbox query answered HTTP ${response.status}`,
    );
  }
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(
      text.startsWith(ANTI_JSON_PREFIX) ? text.slice(ANTI_JSON_PREFIX.length) : text,
    );
  } catch (error) {
    throw new AdapterError("unavailable", "the Instagram mailbox query did not answer JSON", {
      cause: error,
    });
  }
  const data = isRecord(body) && isRecord(body["data"]) ? body["data"] : {};
  const mailbox = data["get_slide_mailbox_for_iris_subscription"];
  const seq = isRecord(mailbox) ? mailbox["iris_inactive_subscription_uq_seq_id"] : undefined;
  if (typeof seq !== "string" || !/^\d+$/.test(seq)) {
    throw new AdapterError("unavailable", "the Instagram mailbox query had no sequence id");
  }
  return BigInt(seq);
}
