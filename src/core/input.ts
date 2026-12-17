import { SERVICES, serviceCommands, serviceNames } from "./services.ts";
import type { ServiceId } from "./types.ts";

export type Command =
  /** `chat` is the name typed after the service word (`/카톡 엄마`); absent when none was. */
  | { readonly name: "service"; readonly service: ServiceId; readonly chat?: string }
  | { readonly name: "search"; readonly query: string }
  | { readonly name: "back" }
  | { readonly name: "home" }
  | { readonly name: "connect"; readonly service: ServiceId | undefined }
  | { readonly name: "disconnect"; readonly service: ServiceId }
  | { readonly name: "cancel" }
  | { readonly name: "help" }
  | { readonly name: "quit" };

/** The commands the TUI's connect flow runs instead of the navigator. */
export type AccountCommand = Extract<Command, { readonly name: "connect" | "disconnect" }>;

export type InputProblem =
  | { readonly kind: "unknownCommand"; readonly command: string }
  | { readonly kind: "missingQuery" }
  | { readonly kind: "missingService" }
  | { readonly kind: "unknownService"; readonly word: string }
  | { readonly kind: "multilineCommand" };

export type ParsedInput =
  | { readonly kind: "command"; readonly command: Command }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "invalid"; readonly problem: InputProblem }
  | { readonly kind: "empty" };

const FIXED = [
  "search",
  "back",
  "home",
  "connect",
  "disconnect",
  "cancel",
  "help",
  "quit",
] as const;
export type Fixed = (typeof FIXED)[number];

/** Korean word first; it is the form a command hint suggests. */
const FIXED_WORDS: Readonly<Record<Fixed, readonly [ko: string, ...others: string[]]>> = {
  search: ["검색", "search"],
  back: ["뒤로", "back"],
  home: ["홈", "home"],
  connect: ["연결", "connect", "login"],
  disconnect: ["연결해제", "disconnect", "logout"],
  cancel: ["취소", "cancel"],
  help: ["도움", "help"],
  quit: ["종료", "quit"],
};

/** Every word of a fixed command, Korean first, without the leading `/`. */
export const commandWords = (kind: Fixed): readonly string[] => FIXED_WORDS[kind];

const FIXED_DESCRIPTIONS: Readonly<Record<Fixed, string>> = {
  search: "메시지 검색",
  back: "이전 화면",
  home: "전체 대화 (홈)",
  connect: "서비스 연결 상태와 연결",
  disconnect: "서비스 연결 해제",
  cancel: "연결 그만두기",
  help: "도움말",
  quit: "종료",
};

/** The argument a fixed command takes, as its usage shows it. */
const FIXED_ARGS: Readonly<
  Partial<Record<Fixed, { readonly text: string; readonly takes: "optional" | "required" }>>
> = {
  search: { text: "<검색어>", takes: "required" },
  connect: { text: "[서비스]", takes: "optional" },
  disconnect: { text: "<서비스>", takes: "required" },
};

const withArg = (kind: Fixed, command: string): string => {
  const arg = FIXED_ARGS[kind];
  return arg === undefined ? command : `${command} ${arg.text}`;
};

type Word = { readonly kind: "service"; readonly service: ServiceId } | { readonly kind: Fixed };

const WORDS: ReadonlyMap<string, Word> = new Map<string, Word>([
  ...SERVICES.flatMap(({ id }) =>
    serviceCommands(id).map((word): [string, Word] => [word, { kind: "service", service: id }]),
  ),
  ...FIXED.flatMap((kind) => FIXED_WORDS[kind].map((word): [string, Word] => [word, { kind }])),
]);

function serviceOf(word: string): ServiceId | undefined {
  const found = WORDS.get(word.toLowerCase());
  return found?.kind === "service" ? found.service : undefined;
}

function accountCommand(name: AccountCommand["name"], arg: string): ParsedInput {
  if (arg === "") {
    return name === "connect"
      ? { kind: "command", command: { name, service: undefined } }
      : { kind: "invalid", problem: { kind: "missingService" } };
  }
  const service = serviceOf(arg);
  return service === undefined
    ? { kind: "invalid", problem: { kind: "unknownService", word: arg } }
    : { kind: "command", command: { name, service } };
}

function toCommand(word: Word, arg: string): ParsedInput {
  switch (word.kind) {
    case "service":
      return {
        kind: "command",
        command:
          arg === ""
            ? { name: "service", service: word.service }
            : { name: "service", service: word.service, chat: arg },
      };
    case "search":
      return arg === ""
        ? { kind: "invalid", problem: { kind: "missingQuery" } }
        : { kind: "command", command: { name: "search", query: arg } };
    case "connect":
    case "disconnect":
      return accountCommand(word.kind, arg);
    case "back":
    case "home":
    case "cancel":
    case "help":
    case "quit":
      return { kind: "command", command: { name: word.kind } };
    default:
      return word satisfies never;
  }
}

/**
 * `/word arg` is a command; `//text` is the plain text `/text`; anything else is plain text.
 * Command words match case-insensitively. Text may span lines; a command may not.
 */
export function parseInput(line: string): ParsedInput {
  const trimmed = line.trim();
  if (trimmed === "") return { kind: "empty" };
  if (trimmed.startsWith("//")) return { kind: "text", text: trimmed.slice(1) };
  if (!trimmed.startsWith("/")) return { kind: "text", text: trimmed };
  if (/[\r\n]/.test(line)) return { kind: "invalid", problem: { kind: "multilineCommand" } };

  const body = trimmed.slice(1);
  const space = body.search(/\s/);
  const name = space === -1 ? body : body.slice(0, space);
  const arg = space === -1 ? "" : body.slice(space).trim();
  const word = WORDS.get(name.toLowerCase());
  return word === undefined
    ? { kind: "invalid", problem: { kind: "unknownCommand", command: name } }
    : toCommand(word, arg);
}

/** Whether `line` is `/취소` (or `/cancel`), which ends a running flow. */
export function isCancel(line: string): boolean {
  const parsed = parseInput(line);
  return parsed.kind === "command" && parsed.command.name === "cancel";
}

/** The slash form of plain text whose first word is a command word: `KAKAO x` -> `/카톡 x`. */
export function commandHint(text: string): string | undefined {
  const [first = "", ...rest] = text.trim().split(/\s+/);
  const word = WORDS.get(first.toLowerCase());
  if (word === undefined) return undefined;
  const ko = word.kind === "service" ? serviceNames(word.service).ko : FIXED_WORDS[word.kind][0];
  return [`/${ko}`, ...rest].join(" ");
}

/** Whether a command word is followed by an argument: `/검색` needs one, `/홈` takes none. */
export type TakesArg = "none" | "optional" | "required";

/** One real command: its Korean word, the other words that run it, and how it is used. */
export interface CatalogueEntry {
  readonly ko: string;
  /** The English (and other) words, without the leading `/`. */
  readonly aliases: readonly string[];
  readonly description: string;
  /** The Korean form with its argument, for example `/검색 <검색어>`. */
  readonly usage: string;
  readonly takesArg: TakesArg;
}

/** Every command, service words first in `helpEntries` order, then the fixed ones in `FIXED` order. */
export function commandCatalogue(): readonly CatalogueEntry[] {
  return [
    ...SERVICES.map(({ id, ko }): CatalogueEntry => {
      const [, ...aliases] = serviceCommands(id);
      return { ko, aliases, description: `${ko} 대화 목록`, usage: `/${ko}`, takesArg: "optional" };
    }),
    ...FIXED.map((kind): CatalogueEntry => {
      const [ko, ...aliases] = FIXED_WORDS[kind];
      const takesArg = FIXED_ARGS[kind]?.takes ?? "none";
      const usage = withArg(kind, `/${ko}`);
      return { ko, aliases, description: FIXED_DESCRIPTIONS[kind], usage, takesArg };
    }),
  ];
}

export interface HelpEntry {
  readonly commands: readonly string[];
  readonly description: string;
}

export function helpEntries(): readonly HelpEntry[] {
  const slash = (words: readonly string[]) => words.map((word) => `/${word}`);
  return [
    ...SERVICES.map(({ id, ko }) => ({
      commands: slash(serviceCommands(id)),
      description: `${ko} 대화 목록`,
    })),
    ...FIXED.map((kind) => ({
      commands: slash(FIXED_WORDS[kind]).map((c) => withArg(kind, c)),
      description: FIXED_DESCRIPTIONS[kind],
    })),
    { commands: ["//<내용>"], description: "/로 시작하는 메시지 보내기" },
    { commands: ["Shift+Enter"], description: "줄바꿈" },
  ];
}
