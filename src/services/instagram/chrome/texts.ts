import { AdapterError } from "../../../core/errors.ts";

/**
 * The errors of the Chrome network module (#88 D9). None of them carries a cookie, token or
 * request value: a path, a platform triple, a Chrome major or a short reason only.
 */
export const tripleError = (triple: string) =>
  new AdapterError("unavailable", `이 기기에서는 인스타 크롬 네트워크를 쓸 수 없어요 (${triple})`);

export const downloadError = (reason: string, options?: ErrorOptions) =>
  new AdapterError("unavailable", `인스타 네트워크 모듈을 받지 못했어요: ${reason}`, options);

export const hashError = (path: string) =>
  new AdapterError("unavailable", `인스타 네트워크 모듈 파일이 고정된 해시와 달라요 (${path})`);

export const helperError = (reason: string, options?: ErrorOptions) =>
  new AdapterError("unavailable", `인스타 네트워크 도우미를 시작하지 못했어요: ${reason}`, options);

export const HELPER_STOPPED_TEXT = "인스타 네트워크 도우미가 멈췄어요. 다시 시도해 주세요";
