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
}

export type Credentials = Readonly<Record<string, string>>;

export interface AdapterContext {
  readonly credentials: Credentials;
  /** A writable directory owned by this service. */
  readonly stateDir: string;
  log(message: string): void;
}

export interface VerifyContext extends AdapterContext {
  /** Aborts when the owner cancels the connect; a verify should stop and write nothing more. */
  readonly signal?: AbortSignal;
}

export interface VerifiedAccount {
  readonly account: string;
}

export interface ServiceDefinition {
  /** Names and commands come from the core service table (`services.ts`). */
  readonly id: ServiceId;
  readonly credentials: readonly CredentialField[];
  /** Risk text the connect flow must show and have confirmed before saving. */
  notice?(credentials: Credentials): string | undefined;
  create(ctx: AdapterContext): Adapter;
  /** Rejects with an `AdapterError` when the credentials do not work. */
  verify(ctx: VerifyContext): Promise<VerifiedAccount>;
}
