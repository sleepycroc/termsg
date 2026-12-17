import type { AccountTexts } from "../config/accounts-env.ts";
import { DEFAULT_PAGE_SIZE } from "../core/navigation.ts";
import { serviceNames } from "../core/services.ts";
import { assertNever } from "../core/types.ts";
import type { LineText } from "./lines.ts";
import type { ServiceStatus } from "./suggest.ts";

/** What a secret answer and any secret inside a flow's notices show instead of the value. */
export const MASK = "•".repeat(8);
export const DEMO_ACCOUNT = "데모";
export const CONNECT_CANCELLED = "연결을 취소했어요";
export const DISCONNECT_CANCELLED = "연결 해제를 취소했어요";
export const DEMO_REFUSAL = "데모 모드에서는 연결을 바꿀 수 없어요";
export const NO_SERVICES = "연결된 서비스가 없어요. /연결 로 연결하세요";
export const BAD_PAGE_SIZE = `chatPageSize 설정이 올바르지 않아 기본값 ${DEFAULT_PAGE_SIZE}을 써요`;
export const PICK_PROMPT = "[연결 선택] >";
export const YES_NO: readonly string[] = ["예", "아니오"];

/** The TUI's Korean messages; `예` and `yes` confirm a notice. */
export const TUI_TEXTS: AccountTexts = {
  name: (id) => serviceNames(id).ko,
  connecting: (name) => `${name} 연결을 시작해요. 그만두려면 Esc 나 /취소`,
  fieldNotice(field) {
    const choices = field.choices === undefined ? "" : ` [${field.choices.join("/")}]`;
    const optional = field.optional === true ? " (선택)" : "";
    const help = field.help === "" ? "" : ` — ${field.help}`;
    return `${field.label}${choices}${optional}${help}`;
  },
  question: (field) => field.label,
  required: (field) => `${field.label}: 값을 입력해 주세요.`,
  chooseOneOf: (choices) => `다음 중에서 골라 주세요: ${choices.join(", ")}`,
  confirmQuestion: YES_NO.join("/"),
  confirmChoices: YES_NO,
  confirmWords: ["예", "yes"],
  notConfirmed: (name) => `${name} 연결을 그만뒀어요: 확인하지 않았어요`,
  failed: (name, error) => `${name} 연결 실패: ${error.kind}: ${error.message}`,
  connected: (name, account) => `${name} 연결됨 (${account})`,
  notConnected: (name) => `${name} 연결이 없어요`,
  disconnected: (name) => `${name} 연결을 해제했어요`,
  loginNotice: (choices) => `로그인 방법 [${choices.join("/")}] — Enter 는 ${choices[0] ?? ""}`,
  loginQuestion: "로그인 방법",
  manualChoice: "직접 입력",
  allChoice: "전체",
  qrTooNarrow: "터미널이 좁아 QR을 그릴 수 없어요. 창을 넓혀 주세요",
  remaining: (time) => `남은 시간 ${time}`,
  loginWaiting: "브라우저에서 로그인하세요.",
  loginUrlHint: "브라우저가 안 열리면 이 주소를 여세요:",
  loginWorking: "로그인 기다리는 중…",
  browserNotOpened: (reason) => `브라우저를 열지 못했어요 (${reason}). 위 주소를 직접 여세요`,
  clientIdLabel: (provider) => `${provider} 앱 Client ID`,
  clientIdHelp: (provider, doc) =>
    `${provider} 에 한 번 등록한 앱의 Client ID 예요. 등록 방법: ${doc}`,
  clientSecretLabel: (provider) => `${provider} 앱 Client Secret`,
};

/** The `연결` entry: one numbered row per service, names padded, then what to do next. */
export function statusLines(statuses: readonly ServiceStatus[], demo: boolean): LineText[] {
  const names = statuses.map((status) => serviceNames(status.service).ko);
  const width = Math.max(0, ...names.map((name) => Bun.stringWidth(name)));
  const rows = statuses.map((status, index): LineText => {
    const name = names[index] ?? "";
    const pad = " ".repeat(width - Bun.stringWidth(name));
    return { tone: "plain", text: `${index + 1}. ${name}${pad}  ${statusText(status)}` };
  });
  const hint = demo
    ? DEMO_REFUSAL
    : statuses.length === 0
      ? "연결할 수 있는 서비스가 없어요."
      : "번호나 이름으로 고르세요. 그만두려면 Esc 나 /취소";
  return [{ tone: "bold", text: "연결" }, ...rows, { tone: "dim", text: hint }];
}

export function statusText({ state }: ServiceStatus): string {
  switch (state.kind) {
    case "connected":
      return `● 연결됨 (${state.account})`;
    case "disconnected":
      return "○ 연결 안 됨";
    case "error":
      return `! 오류: ${state.errorKind}`;
    default:
      return assertNever(state);
  }
}
