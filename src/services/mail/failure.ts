import { AdapterError, type AdapterErrorKind } from "../../core/errors.ts";

const NETWORK_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ECONNECTION",
  "EDNS",
  "ETLS",
  "ESOCKET",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "ETIMEOUT",
  "NoConnection",
  "EConnectionClosed",
]);

/** SMTP codes that fail before the message is handed over, so nothing went out. */
const SMTP_NOT_SENT_CODES: ReadonlySet<string> = new Set([
  "ECONNECTION",
  "EDNS",
  "ETLS",
  "EENVELOPE",
  "EAUTH",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

const PERMANENT_REJECTION = 500;

function codeOf(error: Error): string | undefined {
  return "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function isAuthFailure(error: Error): boolean {
  return (
    codeOf(error) === "EAUTH" ||
    ("authenticationFailed" in error && error.authenticationFailed === true)
  );
}

function wrap(kind: AdapterErrorKind, error: Error): AdapterError {
  return new AdapterError(kind, error.message, { cause: error });
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function connectionFailure(thrown: unknown): AdapterError {
  if (thrown instanceof AdapterError) return thrown;
  const error = asError(thrown);
  if (isAuthFailure(error)) return wrap("auth", error);
  const code = codeOf(error);
  return wrap(code !== undefined && NETWORK_CODES.has(code) ? "network" : "unavailable", error);
}

export function sendFailure(thrown: unknown): AdapterError {
  if (thrown instanceof AdapterError) return thrown;
  const error = asError(thrown);
  if (isAuthFailure(error)) return wrap("auth", error);
  const code = codeOf(error);
  const responseCode =
    "responseCode" in error && typeof error.responseCode === "number" ? error.responseCode : 0;
  const notSent =
    (code !== undefined && SMTP_NOT_SENT_CODES.has(code)) || responseCode >= PERMANENT_REJECTION;
  return wrap(notSent ? "not_sent" : "uncertain", error);
}
