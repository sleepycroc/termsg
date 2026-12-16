import { SERVICE_IDS, type ServiceId } from "./types.ts";

export interface ServiceNames {
  readonly id: ServiceId;
  readonly ko: string;
  readonly en: string;
  readonly aliases: readonly string[];
}

const NAMES = {
  imessage: { ko: "문자", en: "sms", aliases: ["imessage"] },
  slack: { ko: "슬랙", en: "slack", aliases: [] },
  mail: { ko: "메일", en: "mail", aliases: ["email"] },
  discord: { ko: "디코", en: "discord", aliases: [] },
  kakao: { ko: "카톡", en: "kakao", aliases: ["kakaotalk"] },
  instagram: { ko: "인스타", en: "instagram", aliases: ["ig"] },
} as const satisfies Record<ServiceId, Omit<ServiceNames, "id">>;

export const SERVICES: readonly ServiceNames[] = SERVICE_IDS.map((id) => ({ id, ...NAMES[id] }));

export function serviceNames(id: ServiceId): ServiceNames {
  return { id, ...NAMES[id] };
}

/** Every command word (without the leading `/`) that opens this service. */
export function serviceCommands(id: ServiceId): readonly string[] {
  const names = NAMES[id];
  return [names.ko, names.en, ...names.aliases];
}
