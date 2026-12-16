import type { ServiceDefinition } from "../core/adapter.ts";
import { imessageService } from "./imessage/definition.ts";
import { mailService } from "./mail/service.ts";
import { slackService } from "./slack/service.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [
  imessageService,
  slackService,
  mailService,
];
