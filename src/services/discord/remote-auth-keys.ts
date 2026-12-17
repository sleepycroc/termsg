import { AdapterError } from "../../core/errors.ts";

/** RSA-OAEP 2048 with SHA-256, as the remote-auth gateway requires. */
const OAEP = {
  name: "RSA-OAEP",
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: "SHA-256",
} as const;

/** One QR's key pair: a new one for every remote-auth session. */
export interface RemoteAuthKeys {
  /** The base64 SPKI sent in `init`. */
  readonly publicKey: string;
  /** base64url(SHA-256(SPKI)), which `pending_remote_init` must echo. */
  readonly fingerprint: string;
  /** Decrypts a base64 value the gateway or the ticket exchange encrypted with our public key. */
  decrypt(encrypted: string): Promise<Uint8Array>;
}

export function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export async function createRemoteAuthKeys(): Promise<RemoteAuthKeys> {
  const pair = await crypto.subtle.generateKey(OAEP, true, ["encrypt", "decrypt"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", spki));
  return {
    publicKey: Buffer.from(spki).toString("base64"),
    fingerprint: base64url(digest),
    async decrypt(encrypted) {
      try {
        const data = Buffer.from(encrypted, "base64");
        return new Uint8Array(await crypto.subtle.decrypt(OAEP, pair.privateKey, data));
      } catch (error) {
        throw new AdapterError("unavailable", "디스코드가 보낸 암호문을 풀지 못했어요", {
          cause: error,
        });
      }
    },
  };
}
