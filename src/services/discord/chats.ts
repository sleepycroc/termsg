import { chatId, messageId, type Chat, type Message } from "../../core/types.ts";
import type { TokenType } from "./credentials.ts";
import type { DiscordRest } from "./rest.ts";
import {
  list,
  parseChannel,
  parseGuild,
  type DiscordChannel,
  type DiscordGuild,
  type DiscordMessage,
  type DiscordUser,
} from "./wire.ts";

const CHANNEL_TYPE = { guildText: 0, dm: 1, groupDm: 3, guildAnnouncement: 5 } as const;

export function displayName(user: DiscordUser): string {
  return user.globalName ?? user.username;
}

function snowflake(id: string | undefined): bigint {
  return id === undefined ? 0n : BigInt(id);
}

function newestFirst(a: DiscordChannel, b: DiscordChannel): number {
  const diff = snowflake(b.lastMessageId) - snowflake(a.lastMessageId);
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
}

function privateTitle(channel: DiscordChannel): string {
  const names = channel.recipients.map(displayName).join(", ");
  if (channel.type === CHANNEL_TYPE.dm) return names === "" ? "Direct message" : names;
  return channel.name ?? (names === "" ? "Group DM" : names);
}

function chat(id: string, title: string): Chat {
  return { service: "discord", id: chatId(id), title, unread: 0 };
}

async function privateChats(rest: DiscordRest): Promise<Chat[]> {
  const channels = list(await rest.get("/users/@me/channels"), "private channels", parseChannel);
  return channels
    .filter((c) => c.type === CHANNEL_TYPE.dm || c.type === CHANNEL_TYPE.groupDm)
    .toSorted(newestFirst)
    .map((c) => chat(c.id, privateTitle(c)));
}

async function guildChats(rest: DiscordRest, guild: DiscordGuild): Promise<Chat[]> {
  const channels = list(await rest.get(`/guilds/${guild.id}/channels`), "channels", parseChannel);
  return channels
    .filter((c) => c.type === CHANNEL_TYPE.guildText || c.type === CHANNEL_TYPE.guildAnnouncement)
    .toSorted((a, b) => a.position - b.position)
    .map((c) => chat(c.id, `${guild.name} #${c.name ?? c.id}`));
}

export async function listGuilds(rest: DiscordRest): Promise<DiscordGuild[]> {
  return list(await rest.get("/users/@me/guilds"), "guilds", parseGuild);
}

export async function listChats(rest: DiscordRest, tokenType: TokenType): Promise<Chat[]> {
  const [direct, guilds] = await Promise.all([
    tokenType === "user" ? privateChats(rest) : Promise.resolve([]),
    listGuilds(rest),
  ]);
  const perGuild = await Promise.all(guilds.map((guild) => guildChats(rest, guild)));
  return [...direct, ...perGuild.flat()];
}

export function toMessage(message: DiscordMessage, myId: string): Message {
  return {
    service: "discord",
    chatId: chatId(message.channelId),
    id: messageId(message.id),
    sender: displayName(message.author),
    fromMe: message.author.id === myId,
    text: message.content,
    sentAt: message.timestamp,
  };
}
