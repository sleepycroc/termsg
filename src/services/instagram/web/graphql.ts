import { AdapterError } from "../../../core/errors.ts";
import { exchange, sentSecrets, type Fetch, type SessionCell } from "../api.ts";
import { uaMajor } from "../chrome/target.ts";
import { classify } from "../failure.ts";
import type { PageConfig, StoredPage } from "../realtime/page-config.ts";
import type { JsonObject } from "../wire.ts";
import {
  browserHeaders,
  fetchAcceptOf,
  headerValueFlags,
  maxTouchPointsOf,
  type HeaderSource,
} from "./browser-headers.ts";
import { envelope, type Envelope } from "./envelope.ts";
import { answerOf, CODE, notJson, parseBody, settle, type Diagnosis } from "./graphql-answer.ts";
import type { PageHolder } from "./page.ts";
import { WEB_APP_ID, WEB_ORIGIN, type GraphqlOperation, type Variables } from "./protocol.ts";
import { sessionEnded } from "./verdicts.ts";

const REQUEST_TIMEOUT_MS = 20_000;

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

const yes = (flag: boolean): string => (flag ? "yes" : "no");
const seen = (flag: boolean | undefined): string => (flag === undefined ? "unseen" : yes(flag));

/**
 * What a 1357001 message says about the request, as yes/no only: whether `av` was sent and equals
 * `USER_ID`, whether `__user` is the Instagram pk and came from `__eqmc`, the config version, and
 * whether the login browser's own request sent the same `__dyn` / `__csr` (`unseen` when unknown),
 * which network stack sent it with the UA's Chrome major, and whether the header values are the
 * login browser's or Chrome's defaults (no value of any of them).
 */
function actorFlags(
  fields: Envelope,
  page: StoredPage,
  session: { readonly dsUserId: string; readonly userAgent: string } & Pick<
    HeaderSource,
    "hints" | "values"
  >,
  transport: string,
): string[] {
  const { av, __user: user } = fields;
  const { dsUserId } = session;
  return [
    `av ${yes(av !== undefined)}`,
    `av = USER_ID ${yes(av === page.userId)}`,
    `__user = pk ${yes(user === dsUserId)}`,
    `__user from __eqmc ${yes(user !== undefined && user === page.eqmcUser)}`,
    `envelope v${page.version}`,
    `dynEqual ${seen(page.dynEqual)}`,
    `csrEqual ${seen(page.csrEqual)}`,
    `transport=${transport}`,
    `uaMajor=${uaMajor(session.userAgent) ?? "-"}`,
    ...headerValueFlags(session),
  ];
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
  /** `bun`, `curl/<target>` or `rest`, for the failure diagnostics. */
  readonly transport: string;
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
        Accept: fetchAcceptOf(cell.get()),
        "Content-Type": "application/x-www-form-urlencoded",
        "X-CSRFToken": cell.get().csrftoken,
        "X-FB-LSD": page.lsd,
        "X-FB-Friendly-Name": operation.name,
        "X-IG-App-ID": page.webAppId ?? WEB_APP_ID,
        "X-IG-WWW-Claim": claim,
        ...(mid === undefined ? {} : { "X-Mid": mid }),
        "X-IG-Max-Touch-Points": maxTouchPointsOf(cell.get()),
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
      // An id that is absent or 0 is no secret, and redacting "0" would garble the message.
      ...[page.actorEimu, page.eqmcUser, page.userId].filter(
        (id): id is string => id !== undefined && id !== "0",
      ),
      ...(claim === "0" ? [] : [claim]),
    ];
    const fields = fieldsOf(page);
    const flags = actorFlags(fields, page, cell.get(), deps.transport);
    const diagnosis: Diagnosis = { secrets, flags };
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
    return { answer, diagnosis };
  };

  return {
    async run(operation, variables, usable) {
      let page = await deps.pages.current();
      let sent = await once(operation, variables(page), page);
      if (sent.answer.codes.includes(CODE.reload)) {
        page = await deps.pages.reload();
        sent = await once(operation, variables(page), page);
      }
      const settled = settle(operation, sent.answer, usable, sent.diagnosis);
      if (settled instanceof AdapterError) throw settled;
      return settled;
    },
  };
}
