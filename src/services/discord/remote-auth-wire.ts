import { AdapterError } from "../../core/errors.ts";

/** A remote-auth gateway packet: flat JSON whose `op` names it (userdoccers, Remote Authentication). */
export type RemoteAuthPacket =
  | { readonly op: "hello"; readonly heartbeatInterval: number; readonly timeoutMs: number }
  | { readonly op: "heartbeat_ack" }
  | { readonly op: "nonce_proof"; readonly encryptedNonce: string }
  | { readonly op: "pending_remote_init"; readonly fingerprint: string }
  | { readonly op: "pending_ticket"; readonly encryptedUserPayload: string }
  | { readonly op: "pending_login"; readonly ticket: string }
  | { readonly op: "cancel" }
  | { readonly op: "unknown"; readonly name: string };

function malformed(what: string): AdapterError {
  return new AdapterError("unavailable", `디스코드 QR 응답을 읽지 못했어요 (${what})`);
}

function text(packet: object, key: string, op: string): string {
  const value: unknown = Reflect.get(packet, key);
  if (typeof value !== "string" || value === "") throw malformed(`${op}.${key}`);
  return value;
}

function count(packet: object, key: string, op: string): number {
  const value: unknown = Reflect.get(packet, key);
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw malformed(`${op}.${key}`);
  }
  return value;
}

export function parseRemoteAuthPacket(raw: unknown): RemoteAuthPacket {
  if (typeof raw !== "string") throw malformed("not text");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw malformed("not JSON");
  }
  if (typeof parsed !== "object" || parsed === null) throw malformed("not an object");
  const op: unknown = Reflect.get(parsed, "op");
  if (typeof op !== "string") throw malformed("no op");
  switch (op) {
    case "hello":
      return {
        op,
        heartbeatInterval: count(parsed, "heartbeat_interval", op),
        timeoutMs: count(parsed, "timeout_ms", op),
      };
    case "heartbeat_ack":
    case "cancel":
      return { op };
    case "nonce_proof":
      return { op, encryptedNonce: text(parsed, "encrypted_nonce", op) };
    case "pending_remote_init":
      return { op, fingerprint: text(parsed, "fingerprint", op) };
    case "pending_ticket":
      return { op, encryptedUserPayload: text(parsed, "encrypted_user_payload", op) };
    case "pending_login":
      return { op, ticket: text(parsed, "ticket", op) };
    default:
      return { op: "unknown", name: op };
  }
}

/** The username of a decrypted user payload `id:discriminator:avatar:username`. */
export function usernameOf(payload: string): string {
  const username = payload.split(":").slice(3).join(":");
  if (username === "") throw malformed("pending_ticket user");
  return username;
}
