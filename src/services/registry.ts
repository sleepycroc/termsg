import type { ServiceDefinition } from "../core/adapter.ts";
import { discordService } from "./discord/adapter.ts";
import { imessageService } from "./imessage/definition.ts";
import { instagramService } from "./instagram/service.ts";
import { kakaoService } from "./kakao/index.ts";
import { mailService } from "./mail/service.ts";
import { slackService } from "./slack/service.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [
  imessageService,
  slackService,
  kakaoService,
  mailService,
  discordService,
  instagramService,
];
