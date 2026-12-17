# Discord

termsg reads and sends Discord DMs and server channels with its own small client:
REST v10 over `fetch` and Gateway v10 over `WebSocket`. No Discord library is used.

- Service id: `discord`
- Commands: `/디코`, `/discord`

## Credentials

| Field       | Value                                            |
| ----------- | ------------------------------------------------ |
| `token`     | A bot token or a user token (stored as a secret) |
| `tokenType` | `bot` or `user`                                  |

Connecting calls `GET /users/@me` to check the token.

## What each mode can see

|                      | `bot`                                                                                | `user`                                           |
| -------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| Allowed by Discord   | Yes, the official way                                                                | No: it is a self-bot                             |
| Server text channels | Servers the bot was invited to                                                       | Servers you joined                               |
| DMs and group DMs    | Not listed; friend DMs are invisible to bots                                         | Yes                                              |
| Search (`/검색`)     | Not supported                                                                        | Server messages (`/guilds/{id}/messages/search`) |
| Live messages        | Gateway with the GUILDS, GUILD_MESSAGES, DIRECT_MESSAGES and MESSAGE_CONTENT intents | Gateway without intents                          |

Unread counts are not tracked; every chat shows 0 unread.

A history page holds at most 100 messages (`MAX_PAGE` in `src/services/discord/adapter.ts`). That is also the
largest `/이전` count and `chatPageSize`, so termsg never asks for more and no page is cut short.

## Getting a bot token

1. Open the [Discord developer portal](https://discord.com/developers/applications) and create an application.
2. Under **Bot**, press **Reset Token** and copy the token. It is shown once.
3. On the same page, under **Privileged Gateway Intents**, turn on **Message Content Intent** and save.
   Without it the gateway closes with code 4014 and termsg reports a `permission` error
   asking you to enable this intent; message texts would otherwise arrive empty.
4. Under **OAuth2 > URL Generator**, pick the `bot` scope and the permissions
   _View Channels_, _Send Messages_ and _Read Message History_, open the generated URL
   and add the bot to your servers.
5. In termsg connect Discord with token type `bot` and paste the token.

## Using a user token (risky)

A user token makes termsg act as your own account, which Discord calls a self-bot.
**That breaks Discord's Terms of Service and can get the account banned.**
termsg shows this warning and needs your confirmation before it saves a user token.

If you accept the risk: open Discord in a browser, open the developer tools, go to the
Network tab, click any channel, and copy the `Authorization` request header of a request
to `discord.com/api`. Never share this token; it gives full access to your account.

## Owner live-test checklist

Run these once against a real account; nothing above was ever connected to Discord.

1. Bot mode: connecting shows the bot's name with `(bot)`. If it fails, report the error kind and message.
2. Bot mode: the chat list shows `서버 #채널` entries for every server the bot joined, ordered like Discord.
3. Open a channel: the latest messages appear oldest first; scrolling back loads older ones.
4. Send a message from termsg: it appears in the Discord client once, with the right text.
5. Post from the Discord client: the message appears in termsg within a few seconds.
6. Turn the Message Content intent off and reconnect: termsg shows the `permission` error about the intent.
7. Leave termsg running for 10+ minutes, toggle Wi-Fi off and on: live messages keep arriving afterwards.
8. User mode (only if you accept the risk): connecting shows the warning first;
   DMs and group DMs appear above server channels with the friend or group name; search finds a known message.

When a step fails, report the step number, the token type, the error text termsg printed, and,
for step 7, roughly how long the connection was down.
