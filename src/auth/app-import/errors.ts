import { AdapterError } from "../../core/errors.ts";

/** Why an import could not produce a login. */
export type AppImportFailure =
  | "unsupported" // not macOS (the only platform the import reads today)
  | "no-login" // no signed-in app or browser store held a usable login
  | "keychain-denied"; // the macOS keychain prompt was denied or the item is unreadable

/** A recoverable import failure; the login method turns it into a Korean `AdapterError`. */
export class AppImportError extends Error {
  override readonly name = "AppImportError";
  readonly failure: AppImportFailure;

  constructor(failure: AppImportFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.failure = failure;
  }
}

/** Shown with a method's notice, before the macOS keychain prompt appears, so it is never a surprise. */
export const KEYCHAIN_EXPLAIN =
  "가져오는 동안 '키체인 접근 허용' 창이 떠요. 맥 앱에 저장된 로그인을 읽기 위한 것이니 '항상 허용' 또는 '허용'을 눌러 주세요. 허용하지 않으면 다른 방법으로 로그인할 수 있어요.";

/** The Korean message shown when no signed-in login was found, naming the fallback methods. */
export function noLoginMessage(app: string, methods: string): string {
  return `${app}에서 로그인한 계정을 찾지 못했어요. ${app}에 로그인되어 있는지 확인하거나 ${methods}(으)로 로그인해 주세요`;
}

/** The Korean message shown when the macOS keychain prompt was denied. */
export function keychainDeniedMessage(methods: string): string {
  return `맥 키체인 접근을 허용하지 않아 로그인을 가져오지 못했어요. 창이 다시 뜨면 '허용'을 눌러 주세요. 계속 안 되면 ${methods}(으)로 로그인해 주세요`;
}

/** Maps an `AppImportError` to the `AdapterError` the connect flow shows. */
export function importAdapterError(
  error: AppImportError,
  app: string,
  methods: string,
): AdapterError {
  if (error.failure === "unsupported") {
    return new AdapterError("unsupported", "맥에서만 로그인을 가져올 수 있어요");
  }
  if (error.failure === "keychain-denied") {
    return new AdapterError("permission", keychainDeniedMessage(methods), { cause: error });
  }
  return new AdapterError("auth", noLoginMessage(app, methods), { cause: error });
}
