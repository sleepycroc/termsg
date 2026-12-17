/**
 * What the editor suggests under itself while the user types, like omo's `/` list.
 *
 * A provider looks at the text before the edit point and either claims it with a view or passes
 * (`undefined`). `suggestions` asks the providers in `PROVIDERS` order and the first view wins.
 * The editor, its keys and its rows use only `SuggestionView`, so a new kind of suggestion is one
 * more provider and nothing else.
 */
import { commandCatalogue, commandWords, type CatalogueEntry } from "../core/input.ts";
import { sortTimeline } from "../core/matching.ts";
import { SERVICES, serviceCommands, serviceNames } from "../core/services.ts";
import type { Chat, ServiceId } from "../core/types.ts";
import { statusText } from "./account-texts.ts";
import { MAX_ITEM_ROWS } from "./picker.ts";

export interface SuggestionItem {
  /** The primary column, for example `/카톡`. */
  readonly label: string;
  /** The muted text after it. */
  readonly description: string;
  /** Replaces the text before the edit point (and the rest of its word) on Tab or Enter. */
  readonly value: string;
  /** Enter submits `value` as if typed; otherwise Enter only fills it in and keeps editing. */
  readonly runs: boolean;
}

export interface SuggestionView {
  readonly items: readonly SuggestionItem[];
  /** The one muted row shown when `items` is empty: no match, or a usage hint. */
  readonly emptyText: string;
}

export type ChatsView =
  | { readonly state: "unknown" }
  | { readonly state: "loading" }
  | { readonly state: "failed" }
  | { readonly state: "ready"; readonly chats: readonly Chat[] };

export interface ServiceStatus {
  readonly service: ServiceId;
  readonly state:
    | { readonly kind: "connected"; readonly account: string }
    | { readonly kind: "disconnected" }
    | { readonly kind: "error"; readonly errorKind: string };
}

/** What providers may know about the app besides the typed text. */
export interface SuggestContext {
  /** The chats of a service as far as they are loaded (#41). */
  knownChats(service: ServiceId): ChatsView;
  /** Asks for the chats of a service to be loaded (#41). */
  requestChats(service: ServiceId): void;
  /** Every service and whether it is connected (#42). */
  services(): readonly ServiceStatus[];
  /** The answers a running flow such as `/연결` waits for, if one is waiting (#42). */
  flowChoices(): readonly string[] | undefined;
}

export type SuggestionProvider = (
  text: string,
  context: SuggestContext,
) => SuggestionView | undefined;

/**
 * A context with no chats known and no flow waiting, where every service in `connected` counts as
 * connected to an account not known yet (`""`); the app builds its own from the session.
 */
export function stubContext(connected: readonly ServiceId[]): SuggestContext {
  return {
    knownChats: () => ({ state: "unknown" }),
    requestChats: () => {},
    services: () =>
      connected.map((service) => ({ service, state: { kind: "connected", account: "" } })),
    flowChoices: () => undefined,
  };
}

export const NO_MATCH = "일치하는 명령 없음";

/** Compatibility jamo such as `ㅋ` decompose to the initial consonant `카` starts with. */
const folded = (text: string): string => text.normalize("NFKD").toLowerCase();

const words = (entry: CatalogueEntry): readonly string[] => [entry.ko, ...entry.aliases];

/** Items whose words start with `typed` (in order), then those containing it. */
function ranked<T>(items: readonly T[], wordsOf: (item: T) => readonly string[], typed: string) {
  const query = folded(typed);
  const matches = (test: (word: string) => boolean) => (item: T) =>
    wordsOf(item).some((word) => test(folded(word)));
  const prefix = items.filter(matches((word) => word.startsWith(query)));
  const inside = items.filter(
    (item) => !prefix.includes(item) && matches((word) => word.includes(query))(item),
  );
  return [...prefix, ...inside];
}

/** Commands any of whose words start with `typed` (catalogue order), then those containing it. */
export function matchCommands(typed: string): readonly CatalogueEntry[] {
  return ranked(commandCatalogue(), words, typed);
}

const commandItem = (entry: CatalogueEntry): SuggestionItem => ({
  label: `/${entry.ko}`,
  description: [entry.description, entry.aliases.join(", ")].filter(Boolean).join(" · "),
  value: `/${entry.ko} `,
  runs: entry.takesArg !== "required",
});

/**
 * `/word` lists the matching commands; `/word ` followed by anything shows the usage of a known
 * command word. `//text` is plain text and gets nothing.
 */
export const commandProvider: SuggestionProvider = (text) => {
  if (!text.startsWith("/") || text.startsWith("//")) return undefined;
  const body = text.slice(1);
  const space = body.search(/\s/);
  if (space === -1) return { items: matchCommands(body).map(commandItem), emptyText: NO_MATCH };
  const word = folded(body.slice(0, space));
  const entry = commandCatalogue().find((candidate) =>
    words(candidate).some((other) => folded(other) === word),
  );
  return entry === undefined
    ? undefined
    : { items: [], emptyText: `${entry.usage} — ${entry.description}` };
};

export const NO_CHOICE = "일치하는 항목 없음";
export const NO_SERVICE = "일치하는 서비스 없음";

const statusOf = (context: SuggestContext, ko: string): ServiceStatus | undefined =>
  context.services().find((status) => serviceNames(status.service).ko === ko);

const wordsOfChoice = (context: SuggestContext) => (choice: string) => {
  const status = statusOf(context, choice);
  return status === undefined ? [choice] : serviceCommands(status.service);
};

/**
 * The answers a running flow waits for (`/연결` asking which service, a `예/아니오`), matched
 * against the whole typed text; a service also matches its English names and shows its status.
 */
export const flowChoiceProvider: SuggestionProvider = (text, context) => {
  const choices = context.flowChoices();
  if (choices === undefined) return undefined;
  const items = ranked(choices, wordsOfChoice(context), text.trim()).map((choice) => {
    const status = statusOf(context, choice);
    const description = status === undefined ? "" : statusText(status);
    return { label: choice, description, value: choice, runs: true };
  });
  return { items, emptyText: NO_CHOICE };
};

const SERVICE_ARGUMENT = /^\/(\S+)\s+(\S*)$/;

/**
 * The services after `/연결 ` (all of them) and `/연결해제 ` (those with a saved account), with
 * their status. The value keeps the command word as typed and adds the Korean service name.
 */
export const serviceProvider: SuggestionProvider = (text, context) => {
  const match = SERVICE_ARGUMENT.exec(text);
  if (match === null) return undefined;
  const [, word = "", typed = ""] = match;
  const command = word.toLowerCase();
  const disconnecting = commandWords("disconnect").includes(command);
  if (!disconnecting && !commandWords("connect").includes(command)) return undefined;
  const offered = context
    .services()
    .filter((status) => !disconnecting || status.state.kind !== "disconnected");
  const items = ranked(offered, (status) => serviceCommands(status.service), typed).map(
    (status): SuggestionItem => {
      const { ko } = serviceNames(status.service);
      return { label: ko, description: statusText(status), value: `/${word} ${ko}`, runs: true };
    },
  );
  return { items, emptyText: NO_SERVICE };
};

export const NO_CHAT = "일치하는 대화 없음";
export const CHATS_LOADING = "불러오는 중…";
export const CHATS_FAILED = "불러오지 못했어요";

const chatItem =
  (ko: string) =>
  (chat: Chat): SuggestionItem => ({
    label: chat.title,
    description: [
      chat.unread > 0 ? `(${chat.unread})` : "",
      chat.lastMessage?.text.replace(/\s+/g, " ") ?? "",
    ]
      .filter(Boolean)
      .join(" · "),
    value: `/${ko} ${chat.title}`,
    runs: true,
  });

/**
 * `/<service word> <partial>` lists the service's known chats whose title contains `partial`,
 * newest first. A service nothing is known about yet is asked for and shows the loading row.
 */
export const chatProvider: SuggestionProvider = (text, context) => {
  if (!text.startsWith("/") || text.startsWith("//")) return undefined;
  const body = text.slice(1);
  const space = body.search(/\s/);
  if (space === -1) return undefined;
  const word = folded(body.slice(0, space));
  const service = SERVICES.find(({ id }) => serviceCommands(id).some((w) => folded(w) === word));
  if (service === undefined) return undefined;
  const known = context.knownChats(service.id);
  switch (known.state) {
    case "unknown":
      context.requestChats(service.id);
      return { items: [], emptyText: CHATS_LOADING };
    case "loading":
      return { items: [], emptyText: CHATS_LOADING };
    case "failed":
      return { items: [], emptyText: CHATS_FAILED };
    case "ready": {
      const partial = body.slice(space).trim().toLowerCase();
      const chats = sortTimeline(known.chats)
        .filter((chat) => chat.title.toLowerCase().includes(partial))
        .slice(0, MAX_ITEM_ROWS);
      return { items: chats.map(chatItem(service.ko)), emptyText: NO_CHAT };
    }
    default:
      return known satisfies never;
  }
};

/** Fixed order: a waiting flow first, then service and chat arguments, then command words. */
export const PROVIDERS: readonly SuggestionProvider[] = [
  flowChoiceProvider,
  serviceProvider,
  chatProvider,
  commandProvider,
];

/** The first view any of `providers` returns for `text`. */
export const suggestFrom =
  (providers: readonly SuggestionProvider[]) =>
  (text: string, context: SuggestContext): SuggestionView | undefined => {
    for (const provider of providers) {
      const view = provider(text, context);
      if (view !== undefined) return view;
    }
    return undefined;
  };

export const suggestions = suggestFrom(PROVIDERS);
