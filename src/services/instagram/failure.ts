import { AdapterError } from "../../core/errors.ts";
import { isRecord, stringField, type JsonObject } from "./wire.ts";

const AUTH_FAILURES: ReadonlySet<string> = new Set([
  "login_required",
  "checkpoint_required",
  "challenge_required",
]);
const SLOW_DOWN_FAILURES: ReadonlySet<string> = new Set(["feedback_required", "rate_limited"]);
/** Where Instagram puts the reason of a refusal, most specific first. */
const REASON_FIELDS = ["message", "error_type", "error_title", "feedback_message"] as const;
const SNIPPET_LENGTH = 200;
const REDACTED = "[redacted]";

export const USERAGENT_MISMATCH_TEXT =
  "인스타가 요청 형식을 거절했어요 (useragent mismatch). /연결 인스타 를 다시 해 주세요";

export interface Answer {
  readonly text: string;
  readonly body: JsonObject | undefined;
}

export async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text().catch(() => "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  return { text, body: isRecord(parsed) ? parsed : undefined };
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** `text` with every sent secret, as sent and URL-decoded, replaced; longest first. */
export function redact(text: string, secrets: readonly string[]): string {
  const values = [...new Set(secrets.flatMap((secret) => [secret, decoded(secret)]))]
    .filter((value) => value !== "")
    .toSorted((a, b) => b.length - a.length);
  return values.reduce((shown, value) => shown.replaceAll(value, REDACTED), text);
}

/**
 * The error for a response that is not `status: ok`. A 4xx names Instagram's reason, else shows
 * the start of the body with `secrets` redacted; a 5xx, or a 2xx/3xx without JSON, is `network`.
 */
export function classify(
  path: string,
  response: Response,
  answer: Answer,
  secrets: readonly string[],
): AdapterError {
  const { body } = answer;
  const { status } = response;
  const codes =
    body === undefined ? [] : [stringField(body, "error_type"), stringField(body, "message")];
  const auth = codes.find((code) => code !== undefined && AUTH_FAILURES.has(code));
  if (auth !== undefined) {
    return new AdapterError(
      "auth",
      `Instagram rejected the session (${auth}); reconnect Instagram with fresh browser cookies`,
    );
  }
  const slowDown = codes.find((code) => code !== undefined && SLOW_DOWN_FAILURES.has(code));
  if (status === 429 || slowDown !== undefined) {
    return new AdapterError(
      "rate_limited",
      `Instagram asked termsg to slow down (${slowDown ?? `HTTP ${status}`})`,
    );
  }
  if (status >= 500 || (body === undefined && status < 400)) {
    return new AdapterError("network", `Instagram ${path} answered HTTP ${status}`);
  }
  if (codes.includes("useragent mismatch")) {
    return new AdapterError("unavailable", USERAGENT_MISMATCH_TEXT);
  }
  const reason =
    REASON_FIELDS.map((field) => (body === undefined ? undefined : stringField(body, field))).find(
      (value) => value !== undefined,
    ) ?? redact(answer.text, secrets).slice(0, SNIPPET_LENGTH);
  return new AdapterError("unavailable", `Instagram ${path} answered HTTP ${status}: ${reason}`);
}
