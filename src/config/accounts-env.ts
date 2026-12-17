import type { CredentialField, LoginStep, ServiceDefinition } from "../core/adapter.ts";
import type { AdapterError } from "../core/errors.ts";
import { serviceNames } from "../core/services.ts";
import type { ServiceId } from "../core/types.ts";
import type { Prompter } from "./prompt.ts";
import type { CredentialStore } from "./store.ts";

/** What the connect and disconnect flows say, and which answers confirm a notice. */
export interface AccountTexts {
  name(id: ServiceId): string;
  connecting(name: string): string;
  /** Printed before a field is asked; `undefined` prints nothing. */
  fieldNotice(field: CredentialField): string | undefined;
  question(field: CredentialField): string;
  required(field: CredentialField): string;
  chooseOneOf(choices: readonly string[]): string;
  readonly confirmQuestion: string;
  /** Offered as choices for the confirmation, if the prompter can show them. */
  readonly confirmChoices: readonly string[] | undefined;
  readonly confirmWords: readonly string[];
  notConfirmed(name: string): string;
  failed(name: string, error: AdapterError): string;
  connected(name: string, account: string): string;
  notConnected(name: string): string;
  disconnected(name: string): string;
  /**
   * Printed before the login method question with its choices (the methods' labels, then
   * `manualChoice`); the first is what an empty answer picks. `undefined` prints nothing.
   */
  loginNotice(choices: readonly string[]): string | undefined;
  readonly loginQuestion: string;
  /** The last login method choice: every field asked by hand. */
  readonly manualChoice: string;
  /** The answer that picks every option of a multiple choice. */
  readonly allChoice: string;
  /** Shown with the QR's data as text when the terminal is too narrow to draw it. */
  readonly qrTooNarrow: string;
  /** The countdown to a QR's expiry, `m:ss`. */
  remaining(time: string): string;
  readonly loginWaiting: string;
  /** Joined to `loginWaiting` when there is a URL, which follows on its own line. */
  readonly loginUrlHint: string;
  /** What shows while a browser login runs. */
  readonly loginWorking: string;
  browserNotOpened(reason: string): string;
  clientIdLabel(provider: string): string;
  clientIdHelp(provider: string, doc: string): string;
  clientSecretLabel(provider: string): string;
}

/** What a connect is doing while nothing is asked; `undefined` once the browser login ended. */
export type ConnectWork = "login" | "verifying" | undefined;

export interface AccountsEnv {
  readonly services: readonly ServiceDefinition[];
  readonly store: CredentialStore;
  readonly configDir: string;
  readonly prompter: Prompter;
  out(text: string): void;
  err(text: string): void;
  /** Messages and confirm words; `CLI_TEXTS` when absent. */
  readonly texts?: AccountTexts;
  /** Aborts a connect while it logs in or verifies; an aborted attempt saves nothing. */
  readonly signal?: AbortSignal;
  /** Told each secret a browser login returned, so the front end can mask it. */
  secret?(value: string): void;
  /** Told when a browser login starts and ends, and when verifying starts. */
  working?(work: ConnectWork): void;
  /** Draws what a login shows (replacing what it showed before); `undefined` once the login ended. */
  show?(step: LoginStep | undefined): void;
  /** Opens a login URL; the system browser (or `TERMSG_BROWSER`) when absent. */
  openUrl?(url: string): Promise<void>;
}

export function displayName(id: ServiceId): string {
  const names = serviceNames(id);
  return `${names.ko} (${names.en})`;
}

function questionFor(field: CredentialField): string {
  const choices = field.choices === undefined ? "" : ` [${field.choices.join("/")}]`;
  const optional = field.optional === true ? " (optional)" : "";
  return `${field.label}${choices}${optional}: `;
}

/** The command line's English messages; only `yes` confirms a notice. */
export const CLI_TEXTS: AccountTexts = {
  name: displayName,
  connecting: (name) => `Connecting ${name}`,
  fieldNotice: (field) => (field.help === "" ? undefined : field.help),
  question: questionFor,
  required: (field) => `${field.label} is required.`,
  chooseOneOf: (choices) => `Choose one of: ${choices.join(", ")}`,
  confirmQuestion: 'Type "yes" to continue: ',
  confirmChoices: undefined,
  confirmWords: ["yes"],
  notConfirmed: (name) => `termsg: ${name} was not connected: the notice was not confirmed`,
  failed: (name, error) => `termsg: could not connect ${name}: ${error.kind}: ${error.message}`,
  connected: (name, account) => `Connected ${name} as ${account}`,
  notConnected: (name) => `${name} was not connected`,
  disconnected: (name) => `Disconnected ${name}`,
  loginNotice: (choices) =>
    `Login method: ${choices.map((choice, index) => `${index + 1}. ${choice}`).join(", ")} (Enter: ${choices[0] ?? ""})`,
  loginQuestion: "Login method: ",
  manualChoice: "manual",
  allChoice: "all",
  qrTooNarrow: "The terminal is too narrow to draw the QR code; widen the window.",
  remaining: (time) => `Time left ${time}`,
  loginWaiting: "Log in in your browser.",
  loginUrlHint: "If it does not open, open this address:",
  loginWorking: "Waiting for the login… (Ctrl+C cancels)",
  browserNotOpened: (reason) => `Could not open the browser (${reason}); open the address above.`,
  clientIdLabel: (provider) => `${provider} app Client ID`,
  clientIdHelp: (provider, doc) => `The Client ID of the ${provider} app you register once: ${doc}`,
  clientSecretLabel: (provider) => `${provider} app Client Secret`,
};

export const textsOf = (env: AccountsEnv): AccountTexts => env.texts ?? CLI_TEXTS;
