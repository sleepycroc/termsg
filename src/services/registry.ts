import type { ServiceDefinition } from "../core/adapter.ts";
import { slackService } from "./slack/service.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [slackService];
