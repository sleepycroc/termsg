# termsg

termsg puts your messengers (KakaoTalk, Instagram, Discord, Slack, SMS/iMessage and email) into one terminal UI.
It runs full screen like a coding-agent TUI: a header line says where you are, the content of the current
screen fills the middle, a dim status line shows notices and messages from other chats, and an input box
pinned to the bottom sends messages, picks chats and runs `/` commands. Each step below is a whole screen.

```text
전체 대화                                 카톡 · 엄마
1. [카톡] 엄마 (2) · 밥 먹었니
2. [디코] 게임방 (4) · 11시 가능
3. [문자] 아빠 (1) · 주말에 집에 오니?
4. [카톡] 대학동기방 (5) · 콜
...                                       나 14:00  오늘 늦어요
                                          엄마 14:02  알겠어
                                          엄마 18:00  밥 먹었니
                                          나 01:23  안녕
╭────────────────────────────╮     ╭────────────────────────────╮
│ > 엄마                     │     │ [카톡 → 엄마] >          │
╰────────────────────────────╯     ╰────────────────────────────╯
```

Entering a chat replaces the list with its messages, which sit right above the input box with the newest last,
and `안녕` sent there shows once, as its message line. Lists and search results start at the top.
`/뒤로` brings the `카톡` list back and `/검색 회식` replaces it with the numbered hits under `카톡 검색: 회식`.
PageUp/PageDown and ↑/↓ scroll the content; in a chat, a new message that arrives while you are scrolled
up shows `↓ 새 메시지 1` on the status line instead of moving the view.

## Install

Requires [Bun](https://bun.sh) 1.4.2. The KakaoTalk and iMessage services also require macOS.

```sh
bun install
bun link        # puts the `termsg` command on your PATH
termsg --help
termsg --demo   # try the terminal UI with demo chats, no account needed
```

Without `bun link`, use `bun run start` in place of `termsg` (for example `bun run start --demo`).

## Commands

```sh
termsg connect <service>      # link a service; secrets go to the system keychain
termsg status                 # show which services are connected
termsg                        # start the terminal UI with the connected services
termsg disconnect <service>   # unlink a service and delete its keychain items and state
```

`<service>` is any service name from the table below, Korean or English (`termsg connect 슬랙` = `termsg connect slack`).
`connect` asks for each field, shows a warning to confirm for risky modes, checks the login, and saves only when that works.

The config lives in `$XDG_CONFIG_HOME/termsg/config.json` (default `~/.config/termsg/config.json`)
and holds only non-secret fields; secrets are keychain items named `<service>:<key>` under `termsg`.

## Input rules

| You type     | Meaning                                                           |
| ------------ | ----------------------------------------------------------------- |
| plain text   | in a chat: send it; in a list: pick the chat by number or name    |
| `/<command>` | run a command (case-insensitive; Korean and English are the same) |
| `//text`     | send the text `/text`                                             |

| Command (Korean / English)          | Does                 |
| ----------------------------------- | -------------------- |
| `/문자` / `/sms`, `/imessage`       | iMessage / SMS chats |
| `/슬랙` / `/slack`                  | Slack chats          |
| `/메일` / `/mail`, `/email`         | email chats          |
| `/디코` / `/discord`                | Discord chats        |
| `/카톡` / `/kakao`, `/kakaotalk`    | KakaoTalk chats      |
| `/인스타` / `/instagram`, `/ig`     | Instagram chats      |
| `/검색 <query>` / `/search <query>` | search messages      |
| `/뒤로` / `/back`                   | previous screen      |
| `/홈` / `/home`                     | all chats (home)     |
| `/도움` / `/help`                   | help                 |
| `/종료` / `/quit`                   | quit                 |

## Services

Each page explains how to get the credentials, the permissions involved, the limits, and a live-test checklist.

| Service                                     | Method                                                        | Permissions / credentials                                  | Risk                                                     |
| ------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------- |
| [iMessage / SMS](docs/services/imessage.md) | reads `chat.db`, sends through the Messages app (AppleScript) | Full Disk Access, Automation > Messages                    | official: local automation of Apple's own app            |
| [Slack](docs/services/slack.md)             | Slack Web API + Socket Mode with your own internal app        | user token `xoxp-`, optional app token `xapp-`             | official API                                             |
| [Email](docs/services/mail.md)              | IMAP (IDLE) + SMTP                                            | address + app password                                     | official protocols                                       |
| [Discord](docs/services/discord.md)         | REST v10 + Gateway v10                                        | bot token (+ Message Content intent), or user token        | bot: official; user token: against Discord ToS, ban risk |
| [KakaoTalk](docs/services/kakao.md)         | macOS Accessibility automation of KakaoTalk for Mac           | Accessibility for your terminal app; no stored credentials | unofficial automation; account restriction risk          |
| [Instagram](docs/services/instagram.md)     | private Direct endpoints with your browser's session cookies  | `sessionid`, `csrftoken`, `ds_user_id` cookies             | unofficial; checkpoint, re-login or ban risk             |

## v1 limits

- iMessage / SMS and KakaoTalk work only on macOS.
- KakaoTalk for Mac must be running and signed in, the screen must be unlocked, and only messages loaded
  in its chat windows are visible. KakaoTalk keeps one PC session: signing in on another PC signs this Mac out.
- Discord user tokens, Instagram session cookies and KakaoTalk automation use your own account in ways those
  services do not allow; any of them can get the account challenged, restricted or banned. Keep the volume low.
- Attachments are shown as labels (for example `[사진]`); sending is text only.
- A message you send from another device does not update the unread count or preview of a home or list
  row in place; the row is current again after the next screen change.

## Development

```sh
bun run start --help   # run the CLI from the source
bun run check          # lint, format check, typecheck and tests
bun run fmt            # format the code
```

PR evidence for the terminal UI:
`bun scripts/qa/terminal-capture.ts --out <dir> --cols 120 --rows 40 --line /카톡 --resize 90x30 --quit /종료 -- bun src/main.ts --demo`
runs the command in a real PTY of that size, types each `--line`, resizes, quits, and writes one
`NN-<step>.png` and `.txt` per step.
`bun scripts/qa/keychain-connect.ts` runs connect, status and disconnect against the real keychain
with a test-only service and the `termsg-qa` keychain service, then removes what it created.

Git conventions: [docs/contributing/git](docs/contributing/git/)
