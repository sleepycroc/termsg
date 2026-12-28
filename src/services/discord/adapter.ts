import type {
  Adapter,
  AdapterContext,
  MessagePage,
  ServiceDefinition,
} from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { AdapterEvent, ChatId, Message } from "../../core/types.ts";
import { listChats, listGuilds, toMessage } from "./chats.ts";
import {
  DISCORD_CREDENTIALS,
  authorization,
  discordNotice,
  parseDiscordAuth,
  type DiscordAuth,
} from "./credentials.ts";
import { openGateway, type Gateway } from "./gateway.ts";
import type { ImportSystem } from "../../auth/app-import/system.ts";
import { discordQrLogin, REMOTE_AUTH_ENDPOINTS, type RemoteAuthEndpoints } from "./qr-login.ts";
import { discordTokenImport } from "./token-import.ts";
import { createDiscordRest, realTiming, type DiscordRest, type Timing } from "./rest.ts";
import {
  list,
  parseGatewayUrl,
  parseMessage,
  parseSearchHits,
  parseUser,
  type DiscordUser,
} from "./wire.ts";

export interface DiscordEndpoints {
  readonly apiBaseUrl: string;
  readonly timing: Timing;
  readonly jitter: () => number;
  readonly remoteAuth: RemoteAuthEndpoints;
  /** Tests and QA only: a fake OS for the desktop/browser import login. */
  readonly importSystem?: ImportSystem;
}

export const DISCORD_ENDPOINTS: DiscordEndpoints = {
  apiBaseUrl: "https://discord.com/api/v10",
  timing: realTiming,
  jitter: Math.random,
  remoteAuth: REMOTE_AUTH_ENDPOINTS,
};

const MAX_PAGE = 100;

function restFor(auth: DiscordAuth, endpoints: DiscordEndpoints): DiscordRest {
  return createDiscordRest({
    baseUrl: endpoints.apiBaseUrl,
    authorization: authorization(auth),
    timing: endpoints.timing,
  });
}

async function fetchMe(rest: DiscordRest): Promise<DiscordUser> {
  return parseUser(await rest.get("/users/@me"));
}

export function createDiscordAdapter(auth: DiscordAuth, endpoints: DiscordEndpoints): Adapter {
  const rest = restFor(auth, endpoints);
  const listeners = new Set<(event: AdapterEvent) => void>();
  let me: Promise<DiscordUser> | undefined;
  let gateway: Gateway | undefined;

  const self = (): Promise<DiscordUser> => {
    if (me !== undefined) return me;
    const pending = fetchMe(rest);
    me = pending;
    void pending.catch(() => {
      if (me === pending) me = undefined;
    });
    return pending;
  };

  const emit = (event: AdapterEvent) => {
    for (const listener of listeners) listener(event);
  };

  const startGateway = () =>
    openGateway({
      auth,
      identifyUrl: async () => parseGatewayUrl(await rest.get("/gateway")),
      random: endpoints.jitter,
      onMessage: (raw) => {
        self().then(
          (user) => emit({ type: "message", message: toMessage(raw, user.id) }),
          (error: unknown) =>
            emit({
              type: "error",
              error: error instanceof Error ? error : new Error(String(error)),
            }),
        );
      },
      onError: (error) => emit({ type: "error", error }),
      onFatal: (error) => {
        gateway = undefined;
        emit({ type: "error", error });
      },
    });

  return {
    listChats: () => listChats(rest, auth.tokenType),

    async fetchMessages(id: ChatId, page: MessagePage) {
      const limit = Math.min(Math.max(Math.trunc(page.limit), 1), MAX_PAGE);
      const [raw, user] = await Promise.all([
        rest.get(`/channels/${id}/messages`, { limit: String(limit), before: page.before }),
        self(),
      ]);
      return list(raw, "messages", parseMessage)
        .toReversed()
        .map((m) => toMessage(m, user.id));
    },

    async send(id: ChatId, text: string) {
      const sent = parseMessage(await rest.post(`/channels/${id}/messages`, { content: text }));
      return toMessage(sent, sent.author.id);
    },

    async search(query: string) {
      if (auth.tokenType === "bot") {
        throw new AdapterError(
          "unsupported",
          "Discord bots cannot search messages; connect with a user token to search",
        );
      }
      const [guilds, user] = await Promise.all([listGuilds(rest), self()]);
      const perGuild = await Promise.all(
        guilds.map(async (guild) =>
          parseSearchHits(
            await rest.get(`/guilds/${guild.id}/messages/search`, { content: query }),
          ),
        ),
      );
      return perGuild
        .flat()
        .map((m): Message => toMessage(m, user.id))
        .toSorted((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
    },

    subscribe(listener) {
      listeners.add(listener);
      gateway ??= startGateway();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        gateway?.close();
        gateway = undefined;
      };
    },

    async close() {
      listeners.clear();
      gateway?.close();
      gateway = undefined;
    },
  };
}

export function createDiscordService(endpoints: DiscordEndpoints): ServiceDefinition {
  return {
    id: "discord",
    credentials: DISCORD_CREDENTIALS,
    logins: [discordQrLogin(endpoints.remoteAuth), discordTokenImport(endpoints.importSystem)],
    notice: discordNotice,
    create: (ctx: AdapterContext) =>
      createDiscordAdapter(parseDiscordAuth(ctx.credentials), endpoints),
    async verify(ctx: AdapterContext) {
      const auth = parseDiscordAuth(ctx.credentials);
      const user = await fetchMe(restFor(auth, endpoints));
      return { account: auth.tokenType === "bot" ? `${user.username} (bot)` : user.username };
    },
  };
}

export const discordService = createDiscordService(DISCORD_ENDPOINTS);
