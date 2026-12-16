import type { ServiceDefinition } from "../core/adapter.ts";
import { mailService } from "./mail/service.ts";

/** Real service adapters. Each adapter issue adds one import and one entry. */
export const serviceDefinitions: readonly ServiceDefinition[] = [mailService];
