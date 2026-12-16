import type { HelpEntry } from "../core/input.ts";
import { chatSummary, failureText, noticeText } from "../core/labels.ts";
import type { NumberedChat, NumberedHit, Output, View } from "../core/navigation.ts";
import { serviceNames } from "../core/services.ts";
import { assertNever, type Message, type ServiceId } from "../core/types.ts";

export type Tone = "plain" | "heading" | "dim" | "input";

export interface LineText {
  readonly tone: Tone;
  readonly text: string;
}

const tag = (service: ServiceId): string => serviceNames(service).ko;
const plain = (text: string): LineText => ({ tone: "plain", text });
const dim = (text: string): LineText => ({ tone: "dim", text });
const heading = (title: string): LineText => ({ tone: "heading", text: `── ${title} ──` });

export function clock(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const senderOf = (message: Message): string => (message.fromMe ? "나" : message.sender);

function headerTitle(view: View): string {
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
  return dim(`${entry.commands.join(" ")}  ${entry.description}`);
}

export function linesOf(output: Output): readonly LineText[] {
  switch (output.kind) {
    case "header":
      return [heading(headerTitle(output.view))];
    case "chatList":
      return chatLines(output.entries, output.showService);
    case "candidates":
      return [
        dim(`'${output.query}'와 맞는 대화가 여러 개예요. 번호로 골라 주세요.`),
        ...chatLines(output.entries, true),
      ];
    case "results":
      return output.entries.map(hitLine);
    case "message":
      return [
        plain(
          `${senderOf(output.message)} ${clock(output.message.sentAt)}  ${output.message.text}`,
        ),
      ];
    case "notification": {
      const { message, chatTitle } = output;
      return [
        plain(`[${tag(message.service)} ${chatTitle}] ${senderOf(message)}: ${message.text}`),
      ];
    }
    case "notice":
      return [dim(noticeText(output.notice))];
    case "error":
      return [dim(failureText(output.failure))];
    case "help":
      return output.entries.map(helpLine);
    default:
      return assertNever(output);
  }
}
