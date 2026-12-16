import { AdapterError } from "../../core/errors.ts";
import type { SlackCall } from "./api.ts";
import { userDisplayName } from "./wire.ts";

export type UserNames = (userId: string) => Promise<string>;

/**
 * Resolves user ids to display names through `users.info`, asking Slack once
 * per user. A user Slack cannot describe keeps their id as the name.
 */
export function userNames(call: SlackCall): UserNames {
  const cache = new Map<string, Promise<string>>();
  const lookup = async (userId: string): Promise<string> => {
    try {
      return userDisplayName(await call("users.info", { user: userId })) ?? userId;
    } catch (error) {
      if (error instanceof AdapterError && error.kind === "unavailable") return userId;
      cache.delete(userId);
      throw error;
    }
  };
  return (userId) => {
    const known = cache.get(userId);
    if (known !== undefined) return known;
    const pending = lookup(userId);
    cache.set(userId, pending);
    return pending;
  };
}
