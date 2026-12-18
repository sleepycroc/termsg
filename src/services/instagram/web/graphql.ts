import type { Credentials } from "../../../core/adapter.ts";
import { AdapterError } from "../../../core/errors.ts";
import { exchange, rotated, sentSecrets, type Fetch } from "../api.ts";
import { classify } from "../failure.ts";
import { cookieHeader, type IgSession } from "../profile.ts";
import type { PageConfig } from "../realtime/page-config.ts";
import { isRecord, stringField, type JsonObject } from "../wire.ts";
import { LOGGED_OUT_TEXT, sessionEnded, type PageHolder } from "./page.ts";
import {
  ASBD_ID,
  WEB_APP_ID,
  WEB_ORIGIN,
  type GraphqlOperation,
  type Variables,
} from "./protocol.ts";

export const HIDDEN_TEXT = "인스타가 이 내용을 보여 주지 않았어요";
const REQUEST_TIMEOUT_MS = 20_000;
const ANTI_JSON_PREFIX = "for (;;);";
/** Body-level error codes (mautrix `types/error.go:56-58`, `graphql.go:235`). */
const CODE = { rateLimited: 1675004, logIn: 1357001, reload: 1357004, hidden: 1357031 } as const;

export interface GraphqlClient {
  /**
   * Runs `operation` and returns its `data`. Variables are built from the current page config, and
   * built again after a reload. Code 1357004 reloads the page and retries once; nothing else is
   * retried. Partial `errors[]` are ignored when `usable(data)` holds.
   */
  run(
    operation: GraphqlOperation,
    variables: (page: PageConfig) => Variables,
    usable: (data: JsonObject) => boolean,
  ): Promise<JsonObject>;
}

interface Answer {
  readonly data: JsonObject | undefined;
  readonly codes: readonly number[];
  readonly reasons: readonly string[];
}

function parseBody(text: string): JsonObject | undefined {
  try {
    const parsed: unknown = JSON.parse(
      text.startsWith(ANTI_JSON_PREFIX) ? text.slice(ANTI_JSON_PREFIX.length) : text,
    );
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function answerOf(body: JsonObject): Answer {
  const top = body["error"];
  const errors = Array.isArray(body["errors"]) ? body["errors"].filter(isRecord) : [];
  const codes = [
    ...(typeof top === "number" && top !== 0 ? [top] : []),
    ...errors.flatMap((error) => (typeof error["code"] === "number" ? [error["code"]] : [])),
  ];
  const reasons = [
    ...[stringField(body, "errorSummary"), stringField(body, "errorDescription")],
    ...errors.map(
      (error) =>
        stringField(error, "message") ??
        stringField(error, "summary") ??
        stringField(error, "description"),
    ),
  ].flatMap((reason) => reason ?? []);
  const failed = codes.length > 0 || errors.length > 0;
  return {
    data: isRecord(body["data"]) ? body["data"] : undefined,
    codes,
    reasons: failed && reasons.length === 0 ? ["no reason given"] : reasons,
  };
}

function settle(
  operation: GraphqlOperation,
  answer: Answer,
  usable: (data: JsonObject) => boolean,
) {
  const { data, codes, reasons } = answer;
  if (codes.includes(CODE.rateLimited)) {
    return new AdapterError(
      "rate_limited",
      `Instagram asked termsg to slow down (${operation.name})`,
    );
  }
  if (codes.includes(CODE.logIn)) return new AdapterError("auth", LOGGED_OUT_TEXT);
  if (codes.includes(CODE.hidden)) return new AdapterError("unavailable", HIDDEN_TEXT);
  if (codes.includes(CODE.reload)) {
    return new AdapterError(
      "unavailable",
      `Instagram ${operation.name} asked to reload the page again`,
    );
  }
  if (reasons.length > 0 && (data === undefined || !usable(data))) {
    return new AdapterError("unavailable", `Instagram ${operation.name}: ${reasons.join("; ")}`);
  }
  return (
    data ?? new AdapterError("unavailable", `Instagram ${operation.name} answered without data`)
  );
}

/**
 * The web GraphQL client of one session: `POST /api/graphql`, form-encoded, with the inbox page's
 * tokens. `X-IG-WWW-Claim` starts at `0` and follows `x-ig-set-www-claim`; a rotated `csrftoken`
 * or `rur` changes the next requests and is reported to `onRotate`.
 */
export function graphqlClient(deps: {
  readonly url: string;
  readonly session: IgSession;
  readonly pages: PageHolder;
  readonly fetch: Fetch;
  readonly onRotate?: (update: Credentials) => void;
}): GraphqlClient {
  let current = deps.session;
  let claim = "0";

  const request = (operation: GraphqlOperation, variables: Variables, page: PageConfig) =>
    new Request(deps.url, {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({
        __a: "1",
        __d: "www",
        __user: current.dsUserId,
        fb_dtsg: page.dtsg,
        lsd: page.lsd,
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: operation.name,
        variables: JSON.stringify(variables),
        server_timestamps: "true",
        doc_id: operation.docId,
      }),
      headers: {
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookieHeader(current),
        "User-Agent": current.userAgent,
        "X-CSRFToken": current.csrftoken,
        "X-FB-LSD": page.lsd,
        "X-FB-Friendly-Name": operation.name,
        "X-IG-App-ID": page.webAppId ?? WEB_APP_ID,
        "X-ASBD-ID": ASBD_ID,
        "X-IG-WWW-Claim": claim,
        Origin: WEB_ORIGIN,
        Referer: `${WEB_ORIGIN}/direct/inbox/`,
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  const once = async (operation: GraphqlOperation, variables: Variables, page: PageConfig) => {
    const secrets = [
      ...sentSecrets(current),
      page.dtsg,
      page.lsd,
      ...(claim === "0" ? [] : [claim]),
    ];
    const response = await exchange(deps.fetch, request(operation, variables, page));
    const rotation = rotated(current, response);
    if (rotation !== undefined) {
      current = rotation.session;
      deps.onRotate?.(rotation.update);
    }
    claim = response.headers.get("x-ig-set-www-claim") || claim;
    const ended = sessionEnded(response);
    if (ended !== undefined) throw ended;
    const text = await response.text().catch(() => "");
    const body = parseBody(text);
    if (response.status === 429 || response.status >= 500 || body === undefined) {
      throw classify(new URL(deps.url).pathname, response, { text, body }, secrets);
    }
    const answer = answerOf(body);
    if (!response.ok && answer.reasons.length === 0) {
      throw classify(new URL(deps.url).pathname, response, { text, body }, secrets);
    }
    return answer;
  };

  return {
    async run(operation, variables, usable) {
      let page = await deps.pages.current();
      let answer = await once(operation, variables(page), page);
      if (answer.codes.includes(CODE.reload)) {
        page = await deps.pages.reload();
        answer = await once(operation, variables(page), page);
      }
      const settled = settle(operation, answer, usable);
      if (settled instanceof AdapterError) throw settled;
      return settled;
    },
  };
}
