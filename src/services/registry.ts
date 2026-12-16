import type { ServiceDefinition } from "../core/adapter.ts";
import { kakaoService } from "./kakao/index.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [kakaoService];
