import { AdapterError } from "../../../core/errors.ts";
import { redact } from "../failure.ts";
import { titleOf } from "../realtime/page-parse.ts";
import { isRecord, stringField, type JsonObject } from "../wire.ts";
import { WEB_ORIGIN, type GraphqlOperation } from "./protocol.ts";
import { GRAPHQL_LOGIN_TEXT, verdictError, verdictOf } from "./verdicts.ts";

export const HIDDEN_TEXT = "인스타가 이 내용을 보여 주지 않았어요";
const ANTI_JSON_PREFIX = "for (;;);";
/** Body-level error codes (mautrix `types/error.go:56-58`, `graphql.go:235`). */
export const CODE = {
  rateLimited: 1675004,
  logIn: 1357001,
  reload: 1357004,
  hidden: 1357031,
} as const;

export interface Answer {
  readonly data: JsonObject | undefined;
  readonly codes: readonly number[];
  readonly reasons: readonly string[];
  readonly summary: string | undefined;
  readonly description: string | undefined;
  readonly trace: string | undefined;
  readonly redirect: string | undefined;
}

/** What a failure message adds, redacted: the session's sent secrets and the 1357001 flags. */
export interface Diagnosis {
  readonly secrets: readonly string[];
  readonly flags: readonly string[];
}

export function parseBody(text: string): JsonObject | undefined {
  try {
    const parsed: unknown = JSON.parse(
      text.startsWith(ANTI_JSON_PREFIX) ? text.slice(ANTI_JSON_PREFIX.length) : text,
    );
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The path `redirectTo` names, as mautrix logs it (`types/error.go:87-94`). */
const pathOf = (target: string | undefined): string | undefined => {
  if (target === undefined) return undefined;
  return URL.canParse(target, WEB_ORIGIN) ? new URL(target, WEB_ORIGIN).pathname : "(unparseable)";
};

export function answerOf(body: JsonObject): Answer {
  const top = body["error"];
  const errors = Array.isArray(body["errors"]) ? body["errors"].filter(isRecord) : [];
  const codes = [
    ...(typeof top === "number" && top !== 0 ? [top] : []),
    ...errors.flatMap((error) => (typeof error["code"] === "number" ? [error["code"]] : [])),
  ];
  const summary = stringField(body, "errorSummary");
  const description = stringField(body, "errorDescription");
  const reasons = [
    ...[summary, description],
    ...errors.map(
      (error) =>
        stringField(error, "message") ??
        stringField(error, "summary") ??
        stringField(error, "description"),
    ),
  ].flatMap((reason) => reason ?? []);
  const failed = codes.length > 0 || errors.length > 0;
  const trace = [body, ...errors].map((part) => stringField(part, "fbtrace_id")).find(Boolean);
  return {
    data: isRecord(body["data"]) ? body["data"] : undefined,
    codes,
    reasons: failed && reasons.length === 0 ? ["no reason given"] : reasons,
    summary,
    description,
    trace,
    redirect: pathOf(stringField(body, "redirectTo")),
  };
}

const listed = (parts: readonly string[], secrets: readonly string[]): string =>
  parts.length === 0 ? "" : ` [${redact(parts.join("; "), secrets)}]`;

const where = (answer: Answer): string[] => [
  ...(answer.trace === undefined ? [] : [`fbtrace_id ${answer.trace}`]),
  ...(answer.redirect === undefined ? [] : [`redirect ${answer.redirect}`]),
];

/**
 * The answer's data, else its error. Code 1357001 names Instagram's summary, description, trace id
 * and redirect path and the request's actor flags; another error with no usable data names its
 * reasons, trace id and redirect path. Every sent secret is redacted.
 */
export function settle(
  operation: GraphqlOperation,
  answer: Answer,
  usable: (data: JsonObject) => boolean,
  diagnosis: Diagnosis,
): JsonObject | AdapterError {
  const { data, codes, reasons } = answer;
  const { secrets } = diagnosis;
  if (codes.includes(CODE.rateLimited)) {
    return new AdapterError(
      "rate_limited",
      `Instagram asked termsg to slow down (${operation.name})`,
    );
  }
  if (codes.includes(CODE.logIn)) {
    const said = [
      ...(answer.summary === undefined ? [] : [`summary "${answer.summary}"`]),
      ...(answer.description === undefined ? [] : [`description "${answer.description}"`]),
    ];
    const parts = [...said, ...where(answer), ...diagnosis.flags];
    return new AdapterError("auth", `${GRAPHQL_LOGIN_TEXT}${listed(parts, secrets)}`);
  }
  if (codes.includes(CODE.hidden)) return new AdapterError("unavailable", HIDDEN_TEXT);
  if (codes.includes(CODE.reload)) {
    return new AdapterError(
      "unavailable",
      `Instagram ${operation.name} asked to reload the page again`,
    );
  }
  if (reasons.length > 0 && (data === undefined || !usable(data))) {
    const said = redact(reasons.join("; "), secrets);
    return new AdapterError(
      "unavailable",
      `Instagram ${operation.name}: ${said}${listed(where(answer), secrets)}`,
    );
  }
  return (
    data ?? new AdapterError("unavailable", `Instagram ${operation.name} answered without data`)
  );
}

/** The error for an answer that is not JSON: a redirect, else what Instagram sent instead. */
export function notJson(response: Response, text: string): AdapterError {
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
