import type { HelpEntry } from "../core/input.ts";
import { failureText, noticeText } from "../core/labels.ts";
import { applyIncoming } from "../core/matching.ts";
import type { NumberedChat, NumberedHit, Output } from "../core/navigation.ts";
import { assertNever, type Message } from "../core/types.ts";
import { headerTitle, notificationText } from "./lines.ts";

export type Body =
  | { readonly kind: "empty" }
  | {
      readonly kind: "chats";
      readonly entries: readonly NumberedChat[];
      readonly showService: boolean;
    }
  | { readonly kind: "hits"; readonly entries: readonly NumberedHit[] }
  | { readonly kind: "messages"; readonly messages: readonly Message[] };

/** Shown in place of the body until the next submitted line, which restores the body. */
export type Overlay =
  | { readonly kind: "candidates"; readonly entries: readonly NumberedChat[] }
  | { readonly kind: "help"; readonly entries: readonly HelpEntry[] };

export interface Screen {
  /** Changes whenever the body is replaced, so the view starts a fresh scroll. */
  readonly id: number;
  readonly title: string;
  readonly body: Body;
  readonly overlay: Overlay | undefined;
  /** Notices, errors and notifications of the last step that had any. */
  readonly status: readonly string[];
}

export const initialScreen: Screen = {
  id: 0,
  title: "",
  body: { kind: "empty" },
  overlay: undefined,
  status: [],
};

function withIncoming(body: Body, message: Message): Body {
  if (body.kind !== "chats") return body;
  const chats = applyIncoming(
    body.entries.map((entry) => entry.chat),
    message,
  );
  return {
    ...body,
    entries: body.entries.map((entry, index) => ({ ...entry, chat: chats[index] ?? entry.chat })),
  };
}

function appended(body: Body, message: Message): Body {
  return body.kind === "messages"
    ? { kind: "messages", messages: [...body.messages, message] }
    : { kind: "messages", messages: [message] };
}

interface Applied {
  readonly screen: Screen;
  readonly status: readonly string[];
}

function applyOne({ screen, status }: Applied, output: Output): Applied {
  const replaced = (next: Partial<Screen>): Applied => ({
    screen: { ...screen, ...next, id: screen.id + 1 },
    status,
  });
  const noted = (text: string, next: Partial<Screen> = {}): Applied => ({
    screen: { ...screen, ...next },
    status: [...status, text],
  });
  switch (output.kind) {
    case "header":
      return replaced({
        title: headerTitle(output.view),
        body: { kind: "empty" },
        overlay: undefined,
      });
    case "chatList":
      return replaced({
        body: { kind: "chats", entries: output.entries, showService: output.showService },
      });
    case "results":
      return replaced({ body: { kind: "hits", entries: output.entries } });
    case "message":
      return { screen: { ...screen, body: appended(screen.body, output.message) }, status };
    case "candidates": {
      const next = replaced({ overlay: { kind: "candidates", entries: output.entries } });
      return {
        ...next,
        status: [...status, `'${output.query}'와 맞는 대화가 여러 개예요. 번호로 골라 주세요.`],
      };
    }
    case "help":
      return replaced({ overlay: { kind: "help", entries: output.entries } });
    case "notice":
      return noted(noticeText(output.notice));
    case "error":
      return noted(failureText(output.failure));
    case "notification":
      return noted(notificationText(output.message, output.chatTitle), {
        body: withIncoming(screen.body, output.message),
      });
    default:
      return assertNever(output);
  }
}

/** Applies one navigator step; its status texts, if any, replace the status line. */
export function applyOutputs(screen: Screen, outputs: readonly Output[]): Screen {
  const applied = outputs.reduce(applyOne, { screen, status: [] });
  return applied.status.length === 0
    ? applied.screen
    : { ...applied.screen, status: applied.status };
}

/** A submitted line clears the status line and any help or candidates overlay. */
export function submitted(screen: Screen): Screen {
  return {
    ...screen,
    id: screen.overlay === undefined ? screen.id : screen.id + 1,
    overlay: undefined,
    status: [],
  };
}

export function withStatus(screen: Screen, text: string): Screen {
  return { ...screen, status: [text] };
}

/** The number of entries that can arrive while the body is shown: messages of a chat. */
export function growingItems(screen: Screen): number {
  return screen.overlay === undefined && screen.body.kind === "messages"
    ? screen.body.messages.length
    : 0;
}

/** Chats follow the newest message; lists, results, help and candidates start at the top. */
export function followsNewest(screen: Screen): boolean {
  return screen.overlay === undefined && screen.body.kind === "messages";
}
