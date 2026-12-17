import type { AdapterErrorKind } from "./errors.ts";
import type { AccountCommand, HelpEntry } from "./input.ts";
import type { ReadMarks } from "./read-marks.ts";
import type { AdapterEvent, Chat, ChatId, Message, MessageId, ServiceId } from "./types.ts";

/** How many messages a chat page holds when the config sets no valid `chatPageSize`. */
export const DEFAULT_PAGE_SIZE = 10;

export type SearchScope = ServiceId | "all";

export type View =
  | { readonly kind: "home" }
  | { readonly kind: "list"; readonly service: ServiceId }
  | { readonly kind: "chat"; readonly service: ServiceId; readonly chat: Chat }
  | { readonly kind: "results"; readonly scope: SearchScope; readonly query: string };

export interface SearchHit {
  readonly chat: Chat;
  readonly message: Message;
}

export interface NavigatorState {
  readonly view: View;
  /** The numbered chats last shown on `home` or `list`. */
  readonly chats: readonly Chat[];
  /** The numbered hits last shown on `results`. */
  readonly hits: readonly SearchHit[];
  /** Candidates of an ambiguous name; the next number picks one. Empty when none are pending. */
  readonly candidates: readonly Chat[];
  /** The chat name of `/<service> <name>`, picked once the service's list loads. */
  readonly pick: string | undefined;
  /** Messages already printed in the open chat, so a send echo is not printed twice. */
  readonly seen: readonly MessageId[];
  /** Unread messages the owner already read here; kept across screens. */
  readonly read: ReadMarks;
  /** Messages per chat page (`chatPageSize`); kept across screens. */
  readonly pageSize: number;
}

export interface ServiceFailure {
  readonly service: ServiceId;
  readonly kind: AdapterErrorKind;
  readonly message: string;
}

export type Effect =
  | { readonly kind: "loadHome" }
  | { readonly kind: "loadChats"; readonly service: ServiceId }
  | {
      readonly kind: "loadMessages";
      readonly service: ServiceId;
      readonly chatId: ChatId;
      readonly limit: number;
    }
  | {
      readonly kind: "send";
      readonly service: ServiceId;
      readonly chatId: ChatId;
      readonly text: string;
    }
  | { readonly kind: "search"; readonly scope: SearchScope; readonly query: string };

export type NavigatorInput =
  | { readonly kind: "line"; readonly line: string }
  | {
      readonly kind: "homeLoaded";
      readonly chats: readonly Chat[];
      readonly failures: readonly ServiceFailure[];
    }
  | { readonly kind: "chatsLoaded"; readonly service: ServiceId; readonly chats: readonly Chat[] }
  | {
      readonly kind: "messagesLoaded";
      readonly service: ServiceId;
      readonly chatId: ChatId;
      readonly messages: readonly Message[];
    }
  | { readonly kind: "sent"; readonly message: Message }
  | {
      readonly kind: "searchResults";
      readonly scope: SearchScope;
      readonly query: string;
      readonly messages: readonly Message[];
      /** Chats of the searched services, used to title the hits. */
      readonly chats: readonly Chat[];
      readonly failures: readonly ServiceFailure[];
    }
  | { readonly kind: "effectFailed"; readonly effect: Effect; readonly failure: ServiceFailure }
  | { readonly kind: "incoming"; readonly service: ServiceId; readonly event: AdapterEvent };

export interface NumberedChat {
  readonly number: number;
  readonly chat: Chat;
}

export interface NumberedHit {
  readonly number: number;
  readonly chat: Chat;
  readonly message: Message;
}

export type Notice =
  | { readonly code: "noMatch"; readonly query: string }
  /** Plain text matched no chat but starts with a command word; `command` is its slash form. */
  | { readonly code: "commandHint"; readonly query: string; readonly command: string }
  | { readonly code: "badNumber"; readonly number: number; readonly max: number }
  | { readonly code: "alreadyHome" }
  | { readonly code: "unknownCommand"; readonly command: string }
  | { readonly code: "missingQuery" }
  | { readonly code: "missingService" }
  | { readonly code: "unknownService"; readonly word: string }
  | { readonly code: "nothingToCancel" }
  | { readonly code: "multilineCommand" }
  | { readonly code: "badCount" }
  | { readonly code: "chatOnly" }
  | { readonly code: "noResults"; readonly query: string }
  | { readonly code: "pickByNumber" };

export type Output =
  | { readonly kind: "header"; readonly view: View }
  | {
      readonly kind: "chatList";
      readonly entries: readonly NumberedChat[];
      readonly showService: boolean;
    }
  | {
      readonly kind: "candidates";
      readonly query: string;
      readonly entries: readonly NumberedChat[];
    }
  | {
      readonly kind: "results";
      readonly scope: SearchScope;
      readonly query: string;
      readonly entries: readonly NumberedHit[];
    }
  | { readonly kind: "message"; readonly message: Message }
  | { readonly kind: "notification"; readonly message: Message; readonly chatTitle: string }
  | { readonly kind: "notice"; readonly notice: Notice }
  | { readonly kind: "error"; readonly failure: ServiceFailure }
  | { readonly kind: "help"; readonly entries: readonly HelpEntry[] };

export interface Step {
  readonly state: NavigatorState;
  readonly effects: readonly Effect[];
  readonly output: readonly Output[];
  readonly quit: boolean;
  /** `/연결` or `/연결해제`, which the front end runs outside the navigator. */
  readonly account: AccountCommand | undefined;
}
