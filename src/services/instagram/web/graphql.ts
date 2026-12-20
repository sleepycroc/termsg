import { AdapterError } from "../../../core/errors.ts";
import { exchange, sentSecrets, type Fetch, type SessionCell } from "../api.ts";
import { classify } from "../failure.ts";
import type { PageConfig, StoredPage } from "../realtime/page-config.ts";
import { titleOf } from "../realtime/page-parse.ts";
import { isRecord, stringField, type JsonObject } from "../wire.ts";
import { browserHeaders } from "./browser-headers.ts";
import { envelope, type Envelope } from "./envelope.ts";
import type { PageHolder } from "./page.ts";
import { WEB_APP_ID, WEB_ORIGIN, type GraphqlOperation, type Variables } from "./protocol.ts";
import { GRAPHQL_LOGIN_TEXT, sessionEnded, verdictError, verdictOf } from "./verdicts.ts";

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
  if (codes.includes(CODE.logIn)) return new AdapterError("auth", GRAPHQL_LOGIN_TEXT);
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

/** The error for an answer that is not JSON: a redirect, else what Instagram sent instead. */
function notJson(response: Response, text: string): AdapterError {
  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400 && location !== null) {
    const path = new URL(location, WEB_ORIGIN).pathname;
    const verdict = verdictOf(path);
    return verdict === undefined
      ? new AdapterError("unavailable", `인스타 GraphQL 이 ${path}로 보냈어요`)
      : verdictError(verdict);
  }
  const type = response.headers.get("content-type")?.split(";")[0]?.trim() || "빈 답";
  const title = titleOf(text);
  const details = [
    `HTTP ${response.status}`,
    `${Buffer.byteLength(text)} B`,
    ...(title === undefined ? [] : [`title "${title}"`]),
  ];
  return new AdapterError(
    "unavailable",
    `인스타 GraphQL 이 JSON 대신 ${type} 을 줬어요 [${details.join("; ")}]`,
  );
}

/**
 * The web GraphQL client of one session: `POST /api/graphql`, form-encoded, with the inbox page's
 * envelope (`envelope`) and a browser's headers. `X-IG-WWW-Claim` starts at `0` and follows
 * `x-ig-set-www-claim`; every cookie an answer sets goes into the session's jar.
 */
export function graphqlClient(deps: {
  readonly url: string;
  readonly cell: SessionCell;
  readonly pages: PageHolder;
  readonly fetch: Fetch;
  readonly now?: () => number;
  /** `__s` of each loaded page; random unless a test fixes it. */
  readonly sessionId?: () => string;
}): GraphqlClient {
  const { cell } = deps;
  const now = deps.now ?? Date.now;
  const fieldsOf = envelope(deps.sessionId);
  let claim = "0";

  const request = (
    operation: GraphqlOperation,
    variables: Variables,
    page: PageConfig,
    fields: Envelope,
  ) => {
    const mid = cell.get().jar["mid"];
    return new Request(deps.url, {
      method: "POST",
      redirect: "manual",
      body: new URLSearchParams({
        ...fields,
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: operation.name,
        variables: JSON.stringify(variables),
        server_timestamps: "true",
        doc_id: operation.docId,
      }),
      headers: {
        ...browserHeaders(cell.get()),
        Accept: "*/*",
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": cell.get().csrftoken,
        "X-FB-LSD": page.lsd,
        "X-FB-Friendly-Name": operation.name,
        "X-IG-App-ID": page.webAppId ?? WEB_APP_ID,
        "X-IG-WWW-Claim": claim,
        ...(mid === undefined ? {} : { "X-Mid": mid }),
        "X-IG-Max-Touch-Points": "0",
        Origin: WEB_ORIGIN,
        Referer: `${WEB_ORIGIN}/direct/inbox/`,
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  };

  const once = async (operation: GraphqlOperation, variables: Variables, page: StoredPage) => {
    const secrets = [
      ...sentSecrets(cell.get()),
      page.dtsg,
      page.lsd,
      ...(claim === "0" ? [] : [claim]),
    ];
    const fields = fieldsOf(page);
    const response = await exchange(deps.fetch, request(operation, variables, page, fields));
    const ended = sessionEnded(response, now());
    if (ended !== undefined) throw ended;
    cell.absorb(response);
    claim = response.headers.get("x-ig-set-www-claim") || claim;
    const text = await response.text().catch(() => "");
    const body = parseBody(text);
    if (response.status === 429 || response.status >= 500) {
      throw classify(new URL(deps.url).pathname, response, { text, body }, secrets);
    }
    if (body === undefined) throw notJson(response, text);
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
