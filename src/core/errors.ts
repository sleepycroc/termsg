export const ADAPTER_ERROR_KINDS = [
  "auth",
  "permission",
  "rate_limited",
  "network",
  "unsupported",
  "not_sent",
  "uncertain",
  "unavailable",
] as const;

/**
 * - `auth`: credentials rejected or expired
 * - `permission`: the OS or the service denied access (e.g. Full Disk Access, missing scope)
 * - `rate_limited`: the service asked us to slow down
 * - `network`: the service could not be reached
 * - `unsupported`: the adapter cannot do this operation
 * - `not_sent`: a send definitely did not go out
 * - `uncertain`: a send may or may not have gone out
 * - `unavailable`: the backing app or device is not usable now (screen locked, app not running)
 */
export type AdapterErrorKind = (typeof ADAPTER_ERROR_KINDS)[number];

export class AdapterError extends Error {
  override readonly name = "AdapterError";
  readonly kind: AdapterErrorKind;

  constructor(kind: AdapterErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}
