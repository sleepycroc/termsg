declare const chatIdBrand: unique symbol;
declare const messageIdBrand: unique symbol;

export type ChatId = string & { readonly [chatIdBrand]: true };
export type MessageId = string & { readonly [messageIdBrand]: true };

function assertChatId(raw: string): asserts raw is ChatId {
  if (raw === "") throw new RangeError("a chat id must not be empty");
}

function assertMessageId(raw: string): asserts raw is MessageId {
  if (raw === "") throw new RangeError("a message id must not be empty");
}

export function chatId(raw: string): ChatId {
  assertChatId(raw);
  return raw;
}

export function messageId(raw: string): MessageId {
  assertMessageId(raw);
  return raw;
}

export const SERVICE_IDS = ["imessage", "slack", "mail", "discord", "kakao", "instagram"] as const;

export type ServiceId = (typeof SERVICE_IDS)[number];

export interface Message {
  readonly service: ServiceId;
  readonly chatId: ChatId;
  readonly id: MessageId;
  readonly sender: string;
  readonly fromMe: boolean;
  readonly text: string;
  readonly sentAt: Date;
}

export interface Chat {
  readonly service: ServiceId;
  readonly id: ChatId;
  readonly title: string;
  readonly unread: number;
  readonly lastMessage?: Message;
}

export type AdapterEvent =
  | { readonly type: "message"; readonly message: Message }
  | { readonly type: "error"; readonly error: Error };

export function assertNever(value: never): never {
  throw new TypeError(`unexpected variant: ${JSON.stringify(value)}`);
}
