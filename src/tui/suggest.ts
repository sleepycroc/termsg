/**
 * What the editor suggests under itself while the user types, like omo's `/` list.
 *
 * A provider looks at the text before the edit point and either claims it with a view or passes
 * (`undefined`). `suggestions` asks the providers in `PROVIDERS` order and the first view wins.
 * The editor, its keys and its rows use only `SuggestionView`, so a new kind of suggestion is one
 * more provider and nothing else.
 */
import { commandCatalogue, type CatalogueEntry } from "../core/input.ts";
import type { Chat, ServiceId } from "../core/types.ts";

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
 * The context until #41 and #42 fill in their parts: no chats are known, and every service with
 * an adapter counts as connected to an account not known yet (`""`).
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

/** Commands any of whose words start with `typed` (catalogue order), then those containing it. */
export function matchCommands(typed: string): readonly CatalogueEntry[] {
  const query = folded(typed);
  const catalogue = commandCatalogue();
  const any = (test: (word: string) => boolean) => (entry: CatalogueEntry) =>
    words(entry).some((word) => test(folded(word)));
  const prefix = catalogue.filter(any((word) => word.startsWith(query)));
  const inside = catalogue.filter(
    (entry) => !prefix.includes(entry) && any((word) => word.includes(query))(entry),
  );
  return [...prefix, ...inside];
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

/** #42: the answers of a running flow (`/연결` asking which service, for example). */
export const flowChoiceProvider: SuggestionProvider = () => undefined;
/** #42: the services after `/연결 ` and `/연결해제 `, from `context.services()`. */
export const serviceProvider: SuggestionProvider = () => undefined;
/** #41: chat names after a service command, from `context.knownChats()`. */
export const chatProvider: SuggestionProvider = () => undefined;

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
