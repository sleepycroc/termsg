import type { HelpEntry } from "../core/input.ts";
import { chatSummary, failureText, noticeText } from "../core/labels.ts";
import type { BlockTitle, NumberedChat, NumberedHit, Output, View } from "../core/navigation.ts";
import { serviceNames } from "../core/services.ts";
import { LINE_BREAK } from "../core/text.ts";
import { assertNever, type Message, type ServiceId } from "../core/types.ts";

export type Tone = "plain" | "bold" | "dim" | "muted" | "error";

export interface LineText {
  readonly tone: Tone;
  readonly text: string;
}

export const tag = (service: ServiceId): string => serviceNames(service).ko;
const line = (tone: Tone, text: string): LineText => ({ tone, text });
/** A preview, a search hit or a notification stays on one row: its line breaks become spaces. */
const oneLine = (tone: Tone, text: string): LineText => line(tone, text.replace(LINE_BREAK, " "));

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

/** Where the owner is, for the footer: `카톡 › 엄마` in a chat, otherwise the screen title. */
export function locationText(view: View): string {
  return view.kind === "chat" ? `${tag(view.service)} › ${view.chat.title}` : headerTitle(view);
}

export function notificationText(message: Message, chatTitle: string): string {
  return `[${tag(message.service)} ${chatTitle}] ${senderOf(message)}: ${message.text}`;
}

function chatLines(entries: readonly NumberedChat[], showService: boolean): readonly LineText[] {
  if (entries.length === 0) return [line("dim", "대화가 없어요.")];
  return entries.map(({ number, chat }) =>
    oneLine("plain", `${number}. ${chatSummary(chat, showService)}`),
  );
}

function hitLine({ number, chat, message }: NumberedHit): LineText {
  return oneLine(
    "plain",
    `${number}. [${tag(chat.service)} · ${chat.title}] ${senderOf(message)} ${clock(message.sentAt)}  ${message.text}`,
  );
}

function helpLine(entry: HelpEntry): LineText {
  return line("plain", `${entry.commands.join(" ")}  ${entry.description}`);
}

export function messageLine(message: Message): LineText {
  return line("plain", `${senderOf(message)} ${clock(message.sentAt)}  ${message.text}`);
}

function blockTitle({ service, chat, older }: BlockTitle): string {
  const title = headerTitle({ kind: "chat", service, chat });
  return older === undefined ? title : `${title} · 이전 ${older.from}–${older.to}`;
}

/** A conversation block: its title, the messages oldest first, then a send that failed. */
function blockLines(block: Extract<Output, { readonly kind: "block" }>): readonly LineText[] {
  const { title, messages, failed } = block;
  const empty = messages.length === 0 && failed === undefined;
  return [
    ...(title === undefined ? [] : [line("bold", blockTitle(title))]),
    ...(empty ? [line("dim", "대화가 없어요.")] : messages.map(messageLine)),
    ...(failed === undefined ? [] : [line("error", `나  전송 실패  ${failed}`)]),
  ];
}

/** The transcript lines one navigator output prints. */
export function outputLines(output: Output): readonly LineText[] {
  switch (output.kind) {
    case "header":
      return [line("bold", headerTitle(output.view))];
    case "chatList":
      return chatLines(output.entries, output.showService);
    case "candidates":
      return [
        line("dim", `'${output.query}'와 맞는 대화가 여러 개예요. 번호로 골라 주세요.`),
        ...chatLines(output.entries, true),
      ];
    case "results":
      return output.entries.map(hitLine);
    case "block":
      return blockLines(output);
    case "message":
      return [messageLine(output.message)];
    case "notification":
      return [oneLine("muted", notificationText(output.message, output.chatTitle))];
    case "notice":
      return [line("dim", noticeText(output.notice))];
    case "error":
      return [line("error", failureText(output.failure))];
    case "help":
      return [line("bold", "도움말"), ...output.entries.map(helpLine)];
    default:
      return assertNever(output);
  }
}
