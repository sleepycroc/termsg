import type { ServiceDefinition } from "../core/adapter.ts";
import { discordService } from "./discord/adapter.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [discordService];
