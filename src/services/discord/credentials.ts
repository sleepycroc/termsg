import type { CredentialField, Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";

export const TOKEN_TYPES = ["bot", "user"] as const;

export type TokenType = (typeof TOKEN_TYPES)[number];

export interface DiscordAuth {
  readonly token: string;
  readonly tokenType: TokenType;
}

export const DISCORD_CREDENTIALS: readonly CredentialField[] = [
  {
    key: "token",
    label: "Token",
    secret: true,
    help: "A bot token from the Discord developer portal, or your user token (see docs/services/discord.md).",
  },
  {
    key: "tokenType",
    label: "Token type",
    secret: false,
    help: "bot: official, sees servers the bot joined and DMs sent to the bot. user: sees your DMs, but is a self-bot.",
    choices: TOKEN_TYPES,
  },
];

const USER_TOKEN_NOTICE =
  "Using a user token makes termsg a self-bot. That breaks Discord's Terms of Service and can get your account banned. Continue only if you accept that risk.";

function isTokenType(raw: string | undefined): raw is TokenType {
  return TOKEN_TYPES.some((type) => type === raw);
}

export function parseDiscordAuth(credentials: Credentials): DiscordAuth {
  const token = credentials["token"]?.trim() ?? "";
  if (token === "") throw new AdapterError("auth", "the Discord token is empty");
  const tokenType = credentials["tokenType"];
  if (!isTokenType(tokenType)) {
    throw new AdapterError(
      "auth",
      `the Discord token type must be one of: ${TOKEN_TYPES.join(", ")}`,
    );
  }
  return { token, tokenType };
}

export function discordNotice(credentials: Credentials): string | undefined {
  return credentials["tokenType"] === "user" ? USER_TOKEN_NOTICE : undefined;
}

export function authorization(auth: DiscordAuth): string {
  return auth.tokenType === "bot" ? `Bot ${auth.token}` : auth.token;
}
