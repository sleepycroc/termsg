import type { AdapterEvent, Chat, ChatId, Message, MessageId, ServiceId } from "./types.ts";

export interface MessagePage {
  readonly limit: number;
  /** Return only messages older than this one. */
  readonly before?: MessageId;
}

/**
 * A live connection to one service. Every method rejects with an `AdapterError`
 * on an expected failure.
 */
export interface Adapter {
  listChats(): Promise<Chat[]>;
  /** Oldest first. */
  fetchMessages(chatId: ChatId, page: MessagePage): Promise<Message[]>;
  send(chatId: ChatId, text: string): Promise<Message>;
  search?(query: string): Promise<Message[]>;
  /** Returns the unsubscribe function. */
  subscribe(listener: (event: AdapterEvent) => void): () => void;
  close(): Promise<void>;
}

export interface CredentialField {
  readonly key: string;
  readonly label: string;
  readonly secret: boolean;
  readonly help: string;
  readonly optional?: boolean;
  readonly choices?: readonly string[];
  /** Filled only by a browser login (`BrowserLogin.fills`); never asked by hand. */
  readonly hidden?: true;
}

export type Credentials = Readonly<Record<string, string>>;

/** An OAuth app the owner registered once; `config.json` keeps it under `oauth.<provider>`. */
export interface OAuthClient {
  readonly clientId?: string;
  readonly clientSecret?: string;
}

export type OAuthConfig = Readonly<Partial<Record<OAuthProvider, OAuthClient>>>;

/** Where a service finds its native network module: the config directory and `config.json`'s key. */
export interface NetworkSetup {
  readonly configDir: string;
  /** `config.curlImpersonateLibrary`, an absolute path that replaces the module's download. */
  readonly curlImpersonateLibrary: string | undefined;
}

export interface AdapterContext {
  readonly credentials: Credentials;
  /** Set by the config flows; a service that needs no native module ignores it. */
  readonly network?: NetworkSetup;
  /** A writable directory owned by this service. */
  readonly stateDir: string;
  /** The owner's OAuth apps (`config.oauth`); services that log in through OAuth refresh with it. */
  readonly oauth: OAuthConfig;
  log(message: string): void;
  /**
   * Persists changed credentials (a rotated refresh token) where connect saved them: secrets to the
   * credential store, the rest to the config file. Keys the definition does not declare are ignored.
   * While verifying, it only updates what the connect saves after a successful verify.
   */
  saveCredentials(update: Credentials): Promise<void>;
}

export interface VerifyContext extends AdapterContext {
  /** Aborts when the owner cancels the connect; a verify should stop and write nothing more. */
  readonly signal?: AbortSignal;
}

export interface VerifiedAccount {
  readonly account: string;
}

export const OAUTH_PROVIDERS = ["slack", "google", "microsoft"] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];

/** A code typed during a login (an emailed or 2FA code is `secret`, so it is masked). */
export interface AskPrompt {
  readonly label: string;
  readonly help?: string;
  readonly secret?: boolean;
}

export interface ChooseOption {
  readonly id: string;
  readonly label: string;
}

/** Options shown numbered; `multiple` takes `1,3` or every option. */
export interface ChoosePrompt {
  readonly label: string;
  readonly options: readonly ChooseOption[];
  readonly multiple?: boolean;
}

/** What a login shows while it waits: a QR code (with when it expires) or a line of text. */
export type LoginStep =
  | {
      readonly kind: "qr";
      readonly data: string;
      readonly caption: string;
      /** Epoch milliseconds; the flow counts down `남은 시간 m:ss` to it. */
      readonly expiresAt?: number;
    }
  | { readonly kind: "text"; readonly text: string };

/**
 * What a login needs from the connect flow. Its OAuth app is the inherited `oauth`, already
 * holding a Client ID typed in this connect. `ask` and `choose` reject with the abort reason (or
 * `InputClosedError`) when the owner cancels.
 */
export interface LoginContext extends VerifyContext {
  /** Aborts when the owner cancels; the login must close its server and stop. */
  readonly signal: AbortSignal;
  /** `config.browserPath` as written, for a login that drives its own browser. */
  readonly browserPath: unknown;
  /** `config.userAgent` when it is a non-empty string, else a current desktop Chrome UA. */
  readonly userAgent: string;
  /** The stored fields and secrets when the service is already connected. */
  readonly previous?: Credentials;
  /** Opens `url` in the browser; never rejects (a failure is reported and the URL stays printed). */
  openUrl(url: string): Promise<void>;
  /** Shows that the login waits for the owner, with the URL to open by hand when there is one. */
  waiting(url?: string): void;
  /** Asks for a code typed during the login; an empty answer is asked again. */
  ask(prompt: AskPrompt): Promise<string>;
  /** Resolves with the chosen option ids: one, or with `multiple` one or more. */
  choose(prompt: ChoosePrompt): Promise<readonly string[]>;
  /** Replaces what the login showed before; the flow draws it until the login ends. */
  show(step: LoginStep): void;
}

export interface BrowserLogin {
  /** Fields `run` fills; it may return no other key. */
  readonly fills: readonly string[];
  /** Fields no longer asked after a browser login (mail: the password). */
  readonly skips: readonly string[];
  /** Whose OAuth app the login uses; `undefined` when it needs none. */
  provider(answers: Credentials): OAuthProvider | undefined;
  /** Whether the answers typed so far allow a browser login (e.g. a mail provider). */
  available(answers: Credentials): boolean;
  /** Rejects with an `AdapterError` when the login fails, or with the signal's reason. */
  run(ctx: LoginContext): Promise<Credentials>;
}

/** One way to log in; `label` is Korean (`이메일 코드`, `QR`, `브라우저`, `공식 앱(OAuth)`). */
export type LoginMethod = BrowserLogin & {
  readonly id: string;
  readonly label: string;
  /** Risk text shown once before `run`; refusing it goes back to the method question. */
  notice?(): string | undefined;
};

export interface ServiceDefinition {
  /** Names and commands come from the core service table (`services.ts`). */
  readonly id: ServiceId;
  readonly credentials: readonly CredentialField[];
  /**
   * Offered by label, in this order, with `직접 입력` last, before the first visible field any of
   * them fills or skips; the first is what an empty answer picks.
   */
  readonly logins?: readonly LoginMethod[];
  /** Risk text the connect flow must show and have confirmed before saving. */
  notice?(credentials: Credentials): string | undefined;
  create(ctx: AdapterContext): Adapter;
  /** Rejects with an `AdapterError` when the credentials do not work. */
  verify(ctx: VerifyContext): Promise<VerifiedAccount>;
}
