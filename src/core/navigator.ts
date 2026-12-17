import { AdapterError } from "./errors.ts";
import { helpEntries, parseInput, type InputProblem, type ParsedInput } from "./input.ts";
import {
  applyIncoming,
  hintOr,
  isMessageOf,
  numbered,
  parseNumber,
  pickByNumber,
  pickChat,
  sortTimeline,
} from "./matching.ts";
import type {
  NavigatorInput,
  NavigatorState,
  Notice,
  Output,
  SearchHit,
  ServiceFailure,
  Step,
} from "./navigation.ts";
import { applyMarks, markShown } from "./read-marks.ts";
import {
  back,
  enter,
  goHome,
  notice,
  openChat,
  openList,
  openNamed,
  pickLoaded,
  scopeOf,
  step,
} from "./transitions.ts";
import { assertNever, type Chat, type Message, type ServiceId } from "./types.ts";

export { start } from "./transitions.ts";

function pickFromList(state: NavigatorState, text: string): Step {
  const number = parseNumber(text);
  if (number !== undefined && state.candidates.length > 0) {
    const chat = pickByNumber(state.candidates, number);
    return chat === undefined
      ? notice(state, { code: "badNumber", number, max: state.candidates.length })
      : openChat(state, chat);
  }
  const result = pickChat(state.chats, text);
  const cleared = { ...state, candidates: [] };
  switch (result.kind) {
    case "picked":
      return openChat(state, result.chat);
    case "ambiguous":
      return step(
        { ...state, candidates: result.candidates },
        [],
        [{ kind: "candidates", query: text, entries: numbered(result.candidates) }],
      );
    case "noMatch":
      return notice(cleared, hintOr(text, { code: "noMatch", query: text }));
    case "badNumber":
      return notice(cleared, { code: "badNumber", number: result.number, max: result.max });
    default:
      return assertNever(result);
  }
}

function pickHit(state: NavigatorState, text: string): Step {
  const number = parseNumber(text);
  if (number === undefined) return notice(state, hintOr(text, { code: "pickByNumber" }));
  const hit = pickByNumber(state.hits, number);
  return hit === undefined
    ? notice(state, { code: "badNumber", number, max: state.hits.length })
    : openChat(state, hit.chat);
}

function onText(state: NavigatorState, text: string): Step {
  const { view } = state;
  switch (view.kind) {
    case "chat":
      return step(state, [{ kind: "send", service: view.service, chatId: view.chat.id, text }]);
    case "home":
    case "list":
      return pickFromList(state, text);
    case "results":
      return pickHit(state, text);
    default:
      return assertNever(view);
  }
}

function problemNotice(problem: InputProblem): Notice {
  switch (problem.kind) {
    case "unknownCommand":
      return { code: "unknownCommand", command: problem.command };
    case "unknownService":
      return { code: "unknownService", word: problem.word };
    case "missingQuery":
    case "missingService":
    case "multilineCommand":
      return { code: problem.kind };
    default:
      return assertNever(problem);
  }
}

function onLine(state: NavigatorState, parsed: ParsedInput): Step {
  switch (parsed.kind) {
    case "empty":
      return step(state);
    case "text":
      return onText(state, parsed.text);
    case "invalid":
      return notice(state, problemNotice(parsed.problem));
    case "command": {
      const { command } = parsed;
      switch (command.name) {
        case "service":
          return command.chat === undefined
            ? openList(state, command.service)
            : openNamed(state, command.service, command.chat);
        case "search": {
          const scope = scopeOf(state.view);
          return enter(
            state,
            { kind: "results", scope, query: command.query },
            { kind: "search", scope, query: command.query },
          );
        }
        case "back":
          return back(state);
        case "home":
          return goHome(state);
        case "connect":
        case "disconnect":
          return { ...step(state), account: command };
        case "cancel":
          return notice(state, { code: "nothingToCancel" });
        case "help":
          return step(state, [], [{ kind: "help", entries: helpEntries() }]);
        case "quit":
          return { ...step(state), quit: true };
        default:
          return assertNever(command);
      }
    }
    default:
      return assertNever(parsed);
  }
}

function openChatOf(state: NavigatorState): Chat | undefined {
  return state.view.kind === "chat" ? state.view.chat : undefined;
}

function show(state: NavigatorState, messages: readonly Message[]): Step {
  const chat = openChatOf(state);
  const fresh = messages.filter(
    (message) =>
      chat !== undefined && isMessageOf(chat, message) && !state.seen.includes(message.id),
  );
  return step(
    { ...state, seen: [...state.seen, ...fresh.map((message) => message.id)] },
    [],
    fresh.map((message) => ({ kind: "message", message })),
  );
}

function onIncoming(state: NavigatorState, message: Message): Step {
  const chat = openChatOf(state);
  if (chat !== undefined && isMessageOf(chat, message)) {
    if (state.seen.includes(message.id)) return step(state);
    return show({ ...state, read: markShown(state.read, message) }, [message]);
  }
  const known = state.chats.find((candidate) => isMessageOf(candidate, message));
  const next = { ...state, chats: applyIncoming(state.chats, message) };
  return message.fromMe
    ? step(next)
    : step(
        next,
        [],
        [{ kind: "notification", message, chatTitle: known?.title ?? message.sender }],
      );
}

function failureOf(service: ServiceId, error: Error): ServiceFailure {
  return {
    service,
    kind: error instanceof AdapterError ? error.kind : "unavailable",
    message: error.message,
  };
}

function errors(failures: readonly ServiceFailure[]): readonly Output[] {
  return failures.map((failure) => ({ kind: "error", failure }));
}

function hitsOf(messages: readonly Message[], chats: readonly Chat[]): readonly SearchHit[] {
  return messages
    .toSorted((a, b) => b.sentAt.getTime() - a.sentAt.getTime())
    .map((message) => ({
      message,
      chat: chats.find((chat) => isMessageOf(chat, message)) ?? {
        service: message.service,
        id: message.chatId,
        title: message.chatId,
        unread: 0,
      },
    }));
}

export function reduce(state: NavigatorState, input: NavigatorInput): Step {
  const { view } = state;
  switch (input.kind) {
    case "line":
      return onLine(state, parseInput(input.line));
    case "homeLoaded": {
      if (view.kind !== "home") return step(state);
      const marked = applyMarks(state.read, input.chats);
      const chats = sortTimeline(marked.chats);
      return step(
        { ...state, chats, read: marked.marks, candidates: [] },
        [],
        [
          { kind: "chatList", entries: numbered(chats), showService: true },
          ...errors(input.failures),
        ],
      );
    }
    case "chatsLoaded": {
      if (view.kind !== "list" || view.service !== input.service) return step(state);
      const marked = applyMarks(state.read, input.chats);
      const chats = sortTimeline(marked.chats);
      const listed = { ...state, chats, read: marked.marks, candidates: [], pick: undefined };
      return state.pick === undefined
        ? step(listed, [], [{ kind: "chatList", entries: numbered(chats), showService: false }])
        : pickLoaded(listed, state.pick);
    }
    case "messagesLoaded":
      return show(state, input.messages);
    case "sent":
      return show(state, [input.message]);
    case "searchResults": {
      if (view.kind !== "results" || view.scope !== input.scope || view.query !== input.query) {
        return step(state);
      }
      const marked = applyMarks(state.read, input.chats);
      const hits = hitsOf(input.messages, marked.chats);
      const found: Output =
        hits.length === 0
          ? { kind: "notice", notice: { code: "noResults", query: input.query } }
          : {
              kind: "results",
              scope: input.scope,
              query: input.query,
              entries: hits.map((hit, index) => ({ number: index + 1, ...hit })),
            };
      return step({ ...state, hits, read: marked.marks }, [], [found, ...errors(input.failures)]);
    }
    case "effectFailed":
      return step(state, [], errors([input.failure]));
    case "incoming":
      switch (input.event.type) {
        case "message":
          return onIncoming(state, input.event.message);
        case "error":
          return step(state, [], errors([failureOf(input.service, input.event.error)]));
        default:
          return assertNever(input.event);
      }
    default:
      return assertNever(input);
  }
}
