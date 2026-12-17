import { SERVICES, serviceCommands, serviceNames } from "./services.ts";
import type { ServiceId } from "./types.ts";

export type Command =
  | { readonly name: "service"; readonly service: ServiceId }
  | { readonly name: "search"; readonly query: string }
  | { readonly name: "back" }
  | { readonly name: "home" }
  | { readonly name: "help" }
  | { readonly name: "quit" };

export type InputProblem =
  | { readonly kind: "unknownCommand"; readonly command: string }
  | { readonly kind: "missingQuery" }
  | { readonly kind: "multilineCommand" };

export type ParsedInput =
  | { readonly kind: "command"; readonly command: Command }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "invalid"; readonly problem: InputProblem }
  | { readonly kind: "empty" };

const FIXED = ["search", "back", "home", "help", "quit"] as const;
type Fixed = (typeof FIXED)[number];

/** Korean word first; it is the form a command hint suggests. */
const FIXED_WORDS: Readonly<Record<Fixed, readonly [ko: string, en: string]>> = {
  search: ["검색", "search"],
  back: ["뒤로", "back"],
  home: ["홈", "home"],
  help: ["도움", "help"],
  quit: ["종료", "quit"],
};

type Word = { readonly kind: "service"; readonly service: ServiceId } | { readonly kind: Fixed };

const WORDS: ReadonlyMap<string, Word> = new Map<string, Word>([
  ...SERVICES.flatMap(({ id }) =>
    serviceCommands(id).map((word): [string, Word] => [word, { kind: "service", service: id }]),
  ),
  ...FIXED.flatMap((kind) => FIXED_WORDS[kind].map((word): [string, Word] => [word, { kind }])),
]);

function toCommand(word: Word, arg: string): ParsedInput {
  switch (word.kind) {
    case "service":
      return { kind: "command", command: { name: "service", service: word.service } };
    case "search":
      return arg === ""
        ? { kind: "invalid", problem: { kind: "missingQuery" } }
        : { kind: "command", command: { name: "search", query: arg } };
    case "back":
    case "home":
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

/** The slash form of plain text whose first word is a command word: `KAKAO x` -> `/카톡 x`. */
export function commandHint(text: string): string | undefined {
  const [first = "", ...rest] = text.trim().split(/\s+/);
  const word = WORDS.get(first.toLowerCase());
  if (word === undefined) return undefined;
  const ko = word.kind === "service" ? serviceNames(word.service).ko : FIXED_WORDS[word.kind][0];
  return [`/${ko}`, ...rest].join(" ");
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
    { commands: slash(FIXED_WORDS.search).map((c) => `${c} <검색어>`), description: "메시지 검색" },
    { commands: slash(FIXED_WORDS.back), description: "이전 화면" },
    { commands: slash(FIXED_WORDS.home), description: "전체 대화 (홈)" },
    { commands: slash(FIXED_WORDS.help), description: "도움말" },
    { commands: slash(FIXED_WORDS.quit), description: "종료" },
    { commands: ["//<내용>"], description: "/로 시작하는 메시지 보내기" },
    { commands: ["Shift+Enter"], description: "줄바꿈" },
  ];
}
