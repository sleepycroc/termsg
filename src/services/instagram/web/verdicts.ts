import { AdapterError } from "../../../core/errors.ts";
import { fingerprintText, type Fingerprint } from "./fingerprint.ts";

export const NO_TOKENS_TEXT = "인스타 페이지에서 토큰을 찾지 못했어요";

export const noTokens = (print: Fingerprint): AdapterError =>
  new AdapterError("unavailable", `${NO_TOKENS_TEXT} ${fingerprintText(print)}`);
