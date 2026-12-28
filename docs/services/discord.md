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

`/연결 디코` offers three login methods: `QR` (the default, Enter), `맥에 로그인된 앱에서 가져오기` (macOS only),
and `직접 입력`. `QR` and `맥에 로그인된 앱에서 가져오기` fill both fields (`token` and `tokenType` = `user`);
`직접 입력` asks them as before. Either way, connecting calls `GET /users/@me` to check the token.

## Logging in with a QR code

1. termsg first shows the self-bot notice: _디스코드는 사용자 계정 자동화(셀프봇)를 약관으로 금지해요.
   계정이 정지될 수 있어요. 계속할까요?_ Answer `예` to go on. This is the only notice; the save-time
   user-token notice is not asked again.
2. A QR code appears with a countdown (`남은 시간 m:ss`). On the phone, open the Discord app and scan it
   (in the app: Settings > Scan QR Code).
3. termsg shows `폰에서 @<username> 로그인을 확인해 주세요`. Confirm the login on the phone.
4. termsg stores the token as a secret, saves `tokenType` = `user`, and shows `디코 연결됨 (<username>)`.

What can go wrong:

| Situation                                 | What termsg does                                                                        |
| ----------------------------------------- | --------------------------------------------------------------------------------------- |
| You press cancel on the phone             | Stops with `폰에서 취소했어요.`                                                         |
| The QR expires (gateway close code 4003)  | Shows a new QR by itself, up to 3 times, then `QR 시간이 지났어요. 다시 시도해 주세요.` |
| Discord asks for a captcha                | Stops with `디스코드가 캡차를 요구해요. 직접 입력으로 토큰을 넣어 주세요.`              |
| The QR fingerprint does not match our key | Stops without showing the QR                                                            |
| `/취소` or Esc while the QR is shown      | Closes the connection and saves nothing                                                 |

### How the QR login works

termsg implements Discord's remote-auth protocol as documented by the community
([discord-userdoccers, Remote Authentication](https://github.com/discord-userdoccers/discord-userdoccers/blob/master/pages/remote-authentication/desktop.mdx));
no Discord library is used.

1. Open `wss://remote-auth-gateway.discord.gg/?v=2` with `Origin: https://discord.com` and the
   configured User-Agent (`config.userAgent`, else a current desktop Chrome).
2. On `hello`, heartbeat every `heartbeat_interval` ms (a heartbeat left unacknowledged ends the
   login) and start a `timeout_ms` timer; the QR counts down to it.
3. Generate a new RSA-OAEP 2048 / SHA-256 key pair (`crypto.subtle`) for every QR and send `init`
   with the base64 SPKI public key.
4. On `nonce_proof`, decrypt the nonce and send it back base64url-encoded.
5. On `pending_remote_init`, check that the fingerprint is base64url(SHA-256(SPKI)), then show
   `https://discord.com/ra/<fingerprint>` as a QR code.
6. On `pending_ticket`, decrypt the user payload (`id:discriminator:avatar:username`) and show
   the confirm text.
7. On `pending_login`, `POST /api/v9/users/@me/remote-auth/login` with the ticket and decrypt
   `encrypted_token` with the private key.

Close code 4003 is _Timeout_ in the protocol documentation (the session outlived `timeout_ms`);
the `timeout_ms` timer leads to the same new QR when the gateway does not close by itself.
The ticket and the token are never printed or logged.

## Importing from the signed-in app (`맥에 로그인된 앱에서 가져오기`, macOS only)

If you are already signed in to the Discord desktop app, or to Discord in a Chromium-family browser, on this
Mac, this method reuses that login instead of scanning a QR code. It is a user token, so the same self-bot
notice as the QR login is shown and must be confirmed. It is offered only on macOS and is reimplemented from
scratch; it does not use or depend on any third-party tool.

- **What it reads**: the user token from the app's `Local Storage` LevelDB under
  `~/Library/Application Support/Discord` (also `discordcanary`/`discordptb`, or a browser profile's
  `Local Storage/leveldb`). Discord stores the token encrypted (a `dQw4w9WgXcQ:` blob), so termsg decrypts it
  with the app's Safe Storage key. It reads the files read-only, changes nothing, and makes no request other
  than connect's `GET /users/@me`.
- **The keychain prompt**: because the token is encrypted with a key in the login keychain, macOS shows a
  "Discord Safe Storage" (or the browser's "… Safe Storage") access prompt. termsg explains this just before it
  appears; choose **Always Allow** or **Allow**.
- **Stored and behaves like the QR login**: the token is saved as a secret with `tokenType` = `user`, and
  realtime works the same way.
- **If you deny the keychain prompt**: termsg stops with a clear Korean message and suggests `QR` or
  `직접 입력` instead; nothing is saved.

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
The QR login above is the easy way to get one; to paste it instead, pick `직접 입력`.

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
9. QR login: `/연결 디코`, Enter, `예`, scan the QR with the phone app and confirm there; termsg shows
   `폰에서 @<username> 로그인을 확인해 주세요`, then `디코 연결됨`. Pressing cancel on the phone shows
   `폰에서 취소했어요.`; leaving the QR alone until the countdown ends shows a new QR.
10. Import login (only if you accept the self-bot risk): while signed in to the Discord desktop app, run
    `/연결 디코`, pick `맥에 로그인된 앱에서 가져오기`, confirm the self-bot notice, and allow the
    "Discord Safe Storage" keychain prompt. Expect `디코 연결됨 (<username>)`. If you deny the keychain prompt,
    expect a clear message suggesting `QR` or `직접 입력` and nothing saved.

When a step fails, report the step number, the token type, the error text termsg printed, and,
for step 7, roughly how long the connection was down.
