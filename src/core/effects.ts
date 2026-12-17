import type { Adapter } from "./adapter.ts";
import { AdapterError } from "./errors.ts";
import type { Effect, NavigatorInput, SearchScope, ServiceFailure } from "./navigation.ts";
import { assertNever, type Chat, type Message, type ServiceId } from "./types.ts";

export type AdapterMap = ReadonlyMap<ServiceId, Adapter>;

type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: ServiceFailure };

/** Runs one adapter call; an `AdapterError` becomes a failure, any other error propagates. */
async function attempt<T>(
  adapters: AdapterMap,
  service: ServiceId,
  call: (adapter: Adapter) => Promise<T>,
): Promise<Outcome<T>> {
  const adapter = adapters.get(service);
  if (adapter === undefined) {
    return { ok: false, failure: { service, kind: "unavailable", message: "not connected" } };
  }
  try {
    return { ok: true, value: await call(adapter) };
  } catch (error) {
    if (error instanceof AdapterError) {
      return { ok: false, failure: { service, kind: error.kind, message: error.message } };
    }
    throw error;
  }
}

function servicesIn(adapters: AdapterMap, scope: SearchScope): readonly ServiceId[] {
  return scope === "all" ? [...adapters.keys()] : [scope];
}

async function searchOne(
  adapter: Adapter,
  service: ServiceId,
  query: string,
): Promise<{ readonly messages: Message[]; readonly chats: Chat[] }> {
  if (adapter.search === undefined) {
    throw new AdapterError("unsupported", `search is not supported by ${service}`);
  }
  const [messages, chats] = await Promise.all([adapter.search(query), adapter.listChats()]);
  return { messages, chats };
}

/** Runs one navigator effect against the connected adapters and returns the reducer input. */
export async function runEffect(effect: Effect, adapters: AdapterMap): Promise<NavigatorInput> {
  const single = async <T>(
    service: ServiceId,
    call: (adapter: Adapter) => Promise<T>,
    done: (value: T) => NavigatorInput,
  ): Promise<NavigatorInput> => {
    const outcome = await attempt(adapters, service, call);
    return outcome.ok
      ? done(outcome.value)
      : { kind: "effectFailed", effect, failure: outcome.failure };
  };

  switch (effect.kind) {
    case "loadHome": {
      const outcomes = await Promise.all(
        [...adapters.keys()].map((service) => attempt(adapters, service, (a) => a.listChats())),
      );
      return {
        kind: "homeLoaded",
        chats: outcomes.flatMap((o) => (o.ok ? o.value : [])),
        failures: outcomes.flatMap((o) => (o.ok ? [] : [o.failure])),
      };
    }
    case "loadChats":
      return single(
        effect.service,
        (a) => a.listChats(),
        (chats) => ({
          kind: "chatsLoaded",
          service: effect.service,
          chats,
        }),
      );
    case "loadMessages": {
      const { service, chatId, limit, before } = effect;
      return single(
        service,
        (a) => a.fetchMessages(chatId, before === undefined ? { limit } : { limit, before }),
        (messages) =>
          before === undefined
            ? { kind: "messagesLoaded", service, chatId, messages }
            : { kind: "messagesLoaded", service, chatId, messages, before },
      );
    }
    case "send":
      return single(
        effect.service,
        (a) => a.send(effect.chatId, effect.text),
        (message) => ({
          kind: "sent",
          message,
        }),
      );
    case "search": {
      const outcomes = await Promise.all(
        servicesIn(adapters, effect.scope).map((service) =>
          attempt(adapters, service, (a) => searchOne(a, service, effect.query)),
        ),
      );
      return {
        kind: "searchResults",
        scope: effect.scope,
        query: effect.query,
        messages: outcomes.flatMap((o) => (o.ok ? o.value.messages : [])),
        chats: outcomes.flatMap((o) => (o.ok ? o.value.chats : [])),
        failures: outcomes.flatMap((o) => (o.ok ? [] : [o.failure])),
      };
    }
    default:
      return assertNever(effect);
  }
}
