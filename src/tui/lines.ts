import type { HelpEntry } from "../core/input.ts";
import { chatSummary } from "../core/labels.ts";
import type { NumberedChat, NumberedHit, View } from "../core/navigation.ts";
import { serviceNames } from "../core/services.ts";
import { assertNever, type Message, type ServiceId } from "../core/types.ts";
import type { Body, Screen } from "./screen.ts";

export type Tone = "plain" | "dim";

export interface LineText {
  readonly tone: Tone;
  readonly text: string;
}

const tag = (service: ServiceId): string => serviceNames(service).ko;
const plain = (text: string): LineText => ({ tone: "plain", text });
const dim = (text: string): LineText => ({ tone: "dim", text });

export function clock(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const senderOf = (message: Message): string => (message.fromMe ? "나" : message.sender);

export function headerTitle(view: View): string {
  switch (view.kind) {
    case "home":
      return "전체 대화";
    case "list":
      return tag(view.service);
    case "chat":
      return `${tag(view.service)} · ${view.chat.title}`;
    case "results":
      return view.scope === "all"
        ? `검색: ${view.query}`
        : `${tag(view.scope)} 검색: ${view.query}`;
    default:
      return assertNever(view);
  }
}

export function notificationText(message: Message, chatTitle: string): string {
  return `[${tag(message.service)} ${chatTitle}] ${senderOf(message)}: ${message.text}`;
}

function chatLines(entries: readonly NumberedChat[], showService: boolean): readonly LineText[] {
  if (entries.length === 0) return [dim("대화가 없어요.")];
  return entries.map(({ number, chat }) => plain(`${number}. ${chatSummary(chat, showService)}`));
}

function hitLine({ number, chat, message }: NumberedHit): LineText {
  return plain(
    `${number}. [${tag(chat.service)} · ${chat.title}] ${senderOf(message)} ${clock(message.sentAt)}  ${message.text}`,
  );
}

function helpLine(entry: HelpEntry): LineText {
  return plain(`${entry.commands.join(" ")}  ${entry.description}`);
}

function messageLine(message: Message): LineText {
  return plain(`${senderOf(message)} ${clock(message.sentAt)}  ${message.text}`);
}

function bodyLinesOf(body: Body): readonly LineText[] {
  switch (body.kind) {
    case "empty":
      return [];
    case "chats":
      return chatLines(body.entries, body.showService);
    case "hits":
      return body.entries.map(hitLine);
    case "messages":
      return body.messages.map(messageLine);
    default:
      return assertNever(body);
  }
}

export function screenTitle(screen: Screen): string {
  return screen.overlay?.kind === "help" ? "도움말" : screen.title;
}

export function bodyLines(screen: Screen): readonly LineText[] {
  const { overlay } = screen;
  if (overlay === undefined) return bodyLinesOf(screen.body);
  switch (overlay.kind) {
    case "candidates":
      return chatLines(overlay.entries, true);
    case "help":
      return overlay.entries.map(helpLine);
    default:
      return assertNever(overlay);
  }
}
