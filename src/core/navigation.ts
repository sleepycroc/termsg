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

/** The oldest and newest message of a printed block. */
export interface BlockSpan {
  readonly oldest: MessageId;
  readonly newest: MessageId;
}

/** What the navigator knows of the open chat; `enter` starts it empty. */
export interface ChatCache {
  /** Every message fetched or received so far, oldest first: one run back from the newest. */
  readonly messages: readonly Message[];
  /** Whether the opening page has loaded; until then nothing but the header is printed. */
  readonly loaded: boolean;
  /** Where the last printed block sits; absent before the first one. */
  readonly shown: BlockSpan | undefined;
  /** Texts of pending sends whose service echo already came, so no late echo is expected. */
  readonly echoed: readonly string[];
  /** Texts of sends whose echo may still come late; each drops one own message of that text. */
  readonly lateEchoes: readonly string[];
  /** The `/이전` page being fetched: before which message, and how many it prints. */
  readonly olderPending: { readonly before: MessageId; readonly count: number } | undefined;
  /** A fetch of older messages added none: the service has nothing older. */
  readonly exhausted: boolean;
}

export const EMPTY_CACHE: ChatCache = {
  messages: [],
  loaded: false,
  shown: undefined,
  echoed: [],
  lateEchoes: [],
  olderPending: undefined,
  exhausted: false,
};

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
  /** The open chat's messages and paging position; empty on every other screen. */
  readonly cache: ChatCache;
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
      /** Only messages older than this one; absent for the opening page. */
      readonly before?: MessageId;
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
      /** The `before` of the load, echoed back. */
      readonly before?: MessageId;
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
  | {
      readonly kind: "incoming";
      readonly service: ServiceId;
      readonly event: AdapterEvent;
      /** The service's echo of a send still pending; the message `send` returns stands for it. */
      readonly ownEcho?: true;
    };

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
  /** `kakao` adds why KakaoTalk history ends early. */
  | { readonly code: "noOlder"; readonly kakao: boolean }
  | { readonly code: "newest" }
  | { readonly code: "loadingOlder" }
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
  | {
      readonly kind: "block";
      /** The block's own title line; absent under the header that opened the chat. */
      readonly title: BlockTitle | undefined;
      readonly messages: readonly Message[];
      /** Text that could not be sent, shown as the last row. */
      readonly failed: string | undefined;
    }
  | { readonly kind: "message"; readonly message: Message }
  | { readonly kind: "notification"; readonly message: Message; readonly chatTitle: string }
  | { readonly kind: "notice"; readonly notice: Notice }
  | { readonly kind: "error"; readonly failure: ServiceFailure }
  | { readonly kind: "help"; readonly entries: readonly HelpEntry[] };

export interface BlockTitle {
  readonly service: ServiceId;
  readonly chat: Chat;
  /** Counted back from the newest message, which is 1; absent for the latest page. */
  readonly older: { readonly from: number; readonly to: number } | undefined;
}

export interface Step {
  readonly state: NavigatorState;
  readonly effects: readonly Effect[];
  readonly output: readonly Output[];
  readonly quit: boolean;
  /** `/연결` or `/연결해제`, which the front end runs outside the navigator. */
  readonly account: AccountCommand | undefined;
}
