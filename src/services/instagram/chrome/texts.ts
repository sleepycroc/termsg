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

export const profileError = (major: string) =>
  new AdapterError(
    "unavailable",
    `브라우저 크롬 ${major} 버전에 맞는 네트워크 프로필이 없어요. termsg를 업데이트해 주세요`,
  );

export const WINDOWS_TEXT = "윈도우의 인스타 연결은 아직 지원하지 않아요";

export const HELPER_STOPPED_TEXT = "인스타 네트워크 도우미가 멈췄어요. 다시 시도해 주세요";

/** A header no template names; never sent, so a caller's change cannot add an unchecked field. */
export const unknownHeaderError = (name: string) =>
  new AdapterError("unavailable", `인스타 크롬 헤더 템플릿에 없는 헤더예요: ${name}`);
