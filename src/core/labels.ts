import type { Notice, ServiceFailure, View } from "./navigation.ts";
import { serviceNames } from "./services.ts";
import { assertNever, type Chat, type ServiceId } from "./types.ts";

const tag = (service: ServiceId): string => serviceNames(service).ko;

export function promptLabel(view: View): string {
  switch (view.kind) {
    case "home":
      return ">";
    case "list":
      return `[${tag(view.service)}] >`;
    case "chat":
      return `[${tag(view.service)} → ${view.chat.title}] >`;
    case "results":
      return view.scope === "all"
        ? `[검색: ${view.query}] >`
        : `[${tag(view.scope)} 검색: ${view.query}] >`;
    default:
      return assertNever(view);
  }
}

/** `[카톡] 엄마 (2) · 밥 먹었니`; the service tag only when `showService`. */
export function chatSummary(chat: Chat, showService: boolean): string {
  const prefix = showService ? `[${tag(chat.service)}] ` : "";
  const unread = chat.unread > 0 ? ` (${chat.unread})` : "";
  const last = chat.lastMessage === undefined ? "" : ` · ${chat.lastMessage.text}`;
  return `${prefix}${chat.title}${unread}${last}`;
}

export function noticeText(notice: Notice): string {
  switch (notice.code) {
    case "noMatch":
      return `'${notice.query}'와 맞는 대화가 없어요.`;
    case "commandHint":
      return `'${notice.query}'라는 대화는 없어요. 명령은 ${notice.command} 처럼 / 를 붙여 입력하세요.`;
    case "badNumber":
      return notice.max === 0
        ? "고를 항목이 없어요."
        : `${notice.number}번은 없어요. 1-${notice.max} 중에서 골라 주세요.`;
    case "alreadyHome":
      return "이미 홈이에요.";
    case "unknownCommand":
      return `모르는 명령이에요: /${notice.command} (/도움 으로 목록 보기)`;
    case "missingQuery":
      return "검색어를 함께 입력해 주세요: /검색 <검색어>";
    case "missingService":
      return "어떤 서비스를 해제할지 적어 주세요 (예: /연결해제 슬랙)";
    case "unknownService":
      return `모르는 서비스예요: ${notice.word} (/연결 로 목록 보기)`;
    case "nothingToCancel":
      return "취소할 연결이 없어요.";
    case "multilineCommand":
      return "명령은 한 줄로 입력하세요";
    case "badCount":
      return "1부터 100 사이 숫자로 적어 주세요";
    case "chatOnly":
      return "대화방에서만 쓸 수 있어요";
    case "noOlder":
      return notice.kakao
        ? "더 이전 대화가 없어요 (카톡은 창에 불러온 메시지까지만 볼 수 있어요)"
        : "더 이전 대화가 없어요";
    case "newest":
      return "가장 최근이에요";
    case "loadingOlder":
      return "이전 대화를 불러오는 중이에요";
    case "noResults":
      return `'${notice.query}' 검색 결과가 없어요.`;
    case "pickByNumber":
      return "결과 번호를 입력해 주세요.";
    default:
      return assertNever(notice);
  }
}

export function failureText(failure: ServiceFailure): string {
  return `[${tag(failure.service)}] ${failure.kind}: ${failure.message}`;
}
