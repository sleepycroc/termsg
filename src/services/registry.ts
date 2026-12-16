import type { ServiceDefinition } from "../core/adapter.ts";
import { imessageService } from "./imessage/definition.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [imessageService];
