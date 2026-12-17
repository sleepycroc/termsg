import { applyIncoming } from "../core/matching.ts";
import type { NavigatorInput } from "../core/navigation.ts";
import { assertNever, type Chat, type ServiceId } from "../core/types.ts";
import type { ChatsView } from "./suggest.ts";

type Known = Exclude<ChatsView, { readonly state: "unknown" }>;

export interface KnownChats {
  /** Keeps the lists current with what the navigator is fed. */
  observe(input: NavigatorInput): void;
  view(service: ServiceId): ChatsView;
  /** Loads the list of a service nothing is known about yet; at most once per service. */
  request(service: ServiceId): void;
  /** Drops what is known of a service that was disconnected or connected again. */
  forget(service: ServiceId): void;
}

const ready = (chats: readonly Chat[]): Known => ({ state: "ready", chats });

/**
 * The most recent chat list seen per service: the home timeline, a service list, and incoming
 * messages on those chats, for the services connected now. `load` runs the background load of
 * `request`; `changed` is called when it settles. After a failure only the owner opening the
 * service (`/<service>`) loads it again.
 */
export function createKnownChats(
  services: () => readonly ServiceId[],
  load: (service: ServiceId) => Promise<NavigatorInput>,
  changed: () => void,
): KnownChats {
  const lists = new Map<ServiceId, Known>();
  const failed = (service: ServiceId) => {
    if (lists.get(service)?.state !== "ready") lists.set(service, { state: "failed" });
  };

  return {
    observe(input) {
      switch (input.kind) {
        case "homeLoaded": {
          const down = new Set(input.failures.map((failure) => failure.service));
          for (const service of services().filter((candidate) => !down.has(candidate))) {
            lists.set(service, ready(input.chats.filter((chat) => chat.service === service)));
          }
          return;
        }
        case "chatsLoaded":
          lists.set(input.service, ready(input.chats));
          return;
        case "effectFailed":
          if (input.effect.kind === "loadChats") failed(input.effect.service);
          return;
        case "incoming": {
          const known = lists.get(input.service);
          if (input.event.type === "message" && known?.state === "ready") {
            lists.set(input.service, ready(applyIncoming(known.chats, input.event.message)));
          }
          return;
        }
        case "line":
        case "messagesLoaded":
        case "sent":
        case "searchResults":
          return;
        default:
          assertNever(input);
      }
    },
    view: (service) => lists.get(service) ?? { state: "unknown" },
    request(service) {
      if (lists.has(service)) return;
      const loading: Known = { state: "loading" };
      lists.set(service, loading);
      const settle = (input: NavigatorInput | undefined) => {
        // Forgotten or replaced meanwhile: this load belongs to an adapter no longer asked.
        if (lists.get(service) !== loading) return;
        if (input?.kind === "chatsLoaded") lists.set(service, ready(input.chats));
        else failed(service);
        changed();
      };
      // An error other than a typed failure still only shows as the failed row: no transcript.
      load(service).then(settle, () => settle(undefined));
    },
    forget(service) {
      lists.delete(service);
    },
  };
}
