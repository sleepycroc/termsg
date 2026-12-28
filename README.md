# termsg

termsg puts your messengers (KakaoTalk, Instagram, Discord, Slack, SMS/iMessage and email) into one terminal UI.
It works like the omo agent TUI in its regular mode: everything stays in one growing transcript. Each line you
submit is a highlighted block, and what it brought up (a chat list, messages, search results, help, a notice) is
printed under it. Older output scrolls up into your terminal's own scrollback, so the mouse wheel and text
selection work as usual. Only the editor and a two-line footer at the bottom are redrawn.

```text
termsg 0.1.0
/ 명령 · /도움 도움말 · //text 슬래시로 시작하는 메시지 · Shift+Enter 줄바꿈 · Ctrl+C 종료

전체 대화

1. [카톡] 엄마 (2) · 밥 먹었니
2. [디코] 게임방 (4) · 11시 가능
...

  엄마                                     ← your line, on a blue background

카톡 · 엄마

엄마 12:00  아빠가 전화하래                  ← the latest 10 messages
...
나 14:00  오늘 늦어요
엄마 18:00  밥 먹었니

  안녕                                     ← your line, sent

카톡 · 엄마                                 ← the latest page again, ending in it
...
엄마 18:00  밥 먹었니
나 21:30  안녕

───────────────────────────────────────────────────
[카톡 → 엄마] >
───────────────────────────────────────────────────
카톡 › 엄마 • 문자 · 슬랙 · 메일 · 디코 · 카톡 · 인스타
안 읽음 15                                  termsg 0.1.0 demo
```

The prompt label in the editor says where a plain line goes (`>` at home, `[카톡] >` in a list,
`[카톡 → 엄마] >` in a chat). Opening a chat prints its latest page of messages under its title. Each
send reads like an omo turn: your blue block, then one conversation block, `카톡 · 엄마` and the latest page,
ending in the message you sent. Your message shows once, even when the service also reports it back. A send that fails
ends its block with `나  전송 실패  <text>` in red, followed by the error. Messages from other people in the open chat are printed as they arrive;
messages in other chats print a one-line notification such as `[슬랙 #dev] 김팀장: 리뷰 부탁해요`.
While something loads or sends, the editor's top border shows `─── ⠋ 불러오는 중…`. A long or multi-line input grows
the editor until it fills the terminal less one row, and then it scrolls inside; rows after the first start
under the text, after the prompt. ↑/↓ move between the rows of the editor and, from its
first or last row, recall the inputs you submitted earlier. The footer shows
where you are, the connected services, the unread total and the version. When the terminal changes width,
termsg clears it and prints the whole transcript again at the new width. When you quit, the transcript stays
in the terminal and the editor and footer are gone.

## Chat pages

In a chat, `/이전 [n]` (or `/+n`) prints the `n` messages just before the last block, under a title such as
`카톡 · 엄마 · 이전 11–20`; the numbers count back from the newest message, which is 1. `/다음 [n]` (or `/-n`)
prints the `n` messages just after it, from what termsg already has, so it never asks the service. Every page is a new
block with only that page, so nothing repeats in the scrollback.

- `n` is 1 to 100 and defaults to the page size; anything else prints `1부터 100 사이 숫자로 적어 주세요`.
- With no older message left, `/이전` prints `더 이전 대화가 없어요`; a short page prints what exists. At the latest
  page `/다음` prints any messages that arrived since, or `가장 최근이에요`.
- While older messages load, another `/이전` prints `이전 대화를 불러오는 중이에요`.
- A message arriving while you page back is printed as one line and does not move your place; a send returns you
  to the latest page.
- Outside a chat both commands print `대화방에서만 쓸 수 있어요`.

The page size is 10. Set it with `"chatPageSize": <1-100>` in the config file. An invalid value prints
`chatPageSize 설정이 올바르지 않아 기본값 10을 써요` once at startup and uses 10. Saving the config from
`/연결` keeps the value as written. Regular mode prints a whole page even when it is taller than the
terminal, because the scrollback holds it. Fullscreen mode scrolls it in the viewport.

## TUI modes

Like omo, termsg has two modes. Both show the same transcript, editor and footer.

| Mode                | Screen                                                                  | Scrolling                               | After you quit                    |
| ------------------- | ----------------------------------------------------------------------- | --------------------------------------- | --------------------------------- |
| `regular` (default) | main screen; the transcript keeps growing                               | your terminal's scrollback, mouse wheel | the transcript stays              |
| `fullscreen`        | alternate screen; the transcript scrolls in a viewport above the editor | PageUp / PageDown                       | the screen from before comes back |

Pick the mode with `termsg --tui-mode fullscreen` (also `termsg --demo --tui-mode fullscreen`), or set it
once in the config file with `"tuiMode": "fullscreen"`; the flag wins over the config. `--tui-mode` accepts
only `regular` or `fullscreen`, and anything else prints the usage and exits with 2. An invalid `tuiMode` in
the config prints one notice and starts in `regular`.

In fullscreen mode the editor and the footer stay on the last rows. The viewport follows the newest entry;
after PageUp it stays where it is, and the editor's bottom border shows `─── ↓ 새 메시지 N` for the entries
added below until PageDown reaches them again. Sending a line jumps back to the newest entry. ↑/↓ still
recall your earlier lines, and a terminal too small for the layout shows `창이 너무 작아요` until it grows.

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
termsg                        # start the terminal UI; connect services there with /연결
termsg connect <service>      # link a service from the shell; secrets go to the system keychain
termsg status                 # show which services are connected
termsg disconnect <service>   # unlink a service and delete its keychain items and state
```

`<service>` is any service name from the table below, Korean or English (`termsg connect 슬랙` = `termsg connect slack`).
`connect` asks for each field, shows a warning to confirm for risky modes, checks the login, and saves only when that works.

## Connecting inside the TUI

Like omo's `/login`, termsg connects services without leaving the terminal UI. It starts even with nothing
connected and then says `연결된 서비스가 없어요. /연결 로 연결하세요`.

- `/연결` lists every service as `● 연결됨 (<account>)`, `○ 연결 안 됨` or `! 오류: <kind>` (an adapter that
  failed to start) and waits for a pick by number or name under the prompt `[연결 선택] >`.
- `/연결 <service>` asks each field under a prompt such as `[슬랙 연결: Token] >`, with the field's help printed
  above it and its choices listed under the editor. A secret field shows one `•` per character, its answer
  shows as `••••••••` in the transcript, and nothing typed in the flow goes into ↑ history or to a chat. A
  risky mode asks for `예` (or `yes`); anything else stops. While the login is checked the top border shows
  `로그인 확인 중…`; then `<서비스> 연결됨 (<account>)` or `<서비스> 연결 실패: <kind>: <message>`. A connected
  service joins the footer and works at once; a failed or cancelled attempt saves nothing.
- A service with logins asks `로그인 방법` with its methods (for example `브라우저`) and `직접 입력` right before the
  first field a login fills; Enter picks the first method. See [Browser login](#브라우저-로그인).
- `/연결해제 <service>` asks `<서비스> 연결을 해제할까요? 예/아니오`; `예` closes the service and removes its config
  entry, keychain items and state, and a list or chat of that service goes back home.
- `/취소` or Esc leaves pick mode or cancels the flow at any step, also while the login is checked. With a list
  of choices open, the first Esc closes the list and the second cancels.
- `--demo` shows the demo services as connected and refuses to connect or disconnect.

The config lives in `$XDG_CONFIG_HOME/termsg/config.json` (default `~/.config/termsg/config.json`)
and holds only non-secret fields; secrets are keychain items named `<service>:<key>` under `termsg`.

## 브라우저 로그인

Where a service has a login, you do not paste tokens or cookies. `/연결 <service>` (and
`termsg connect <service>`, as `Login method: 1. 브라우저, 2. manual`) asks `로그인 방법` right before the first
field any of its logins fills, offering each method that fits the answers so far, then `직접 입력`. The first
method is the default on Enter; a number, the label or (on the command line) the method's id such as `browser`
also picks one. `브라우저` opens your browser; you log in and approve, and termsg fills the credentials itself,
then checks and saves them like typed ones. `직접 입력` asks every field as before.

- A method with a risk notice shows it once before it starts and asks `예/아니오` (`yes` on the command line);
  `아니오` goes back to `로그인 방법`, and a confirmed method notice is not asked again before saving.
- A login may ask for a code it sent you (typed like a secret, shown as `••••••••`), let you pick from a numbered list
  (`2`, a label, `1,3` or `전체` / `all` when several can be picked; Enter picks `1`), or show a QR code to scan
  with your phone. The TUI draws the QR above the editor with `남은 시간 m:ss` and leaves one line in the
  transcript when the login ends; a terminal too narrow for it shows
  `터미널이 좁아 QR을 그릴 수 없어요. 창을 넓혀 주세요` and the address as text. `termsg connect` prints the QR once and
  again only when the login shows a new one. `/연결` again on a connected service lets the login see what is stored.

- While it waits, termsg prints `브라우저에서 로그인하세요. 브라우저가 안 열리면 이 주소를 여세요:` with the address on the
  next line, and the top border shows `로그인 기다리는 중…`. `/취소` or Esc (Ctrl+C in `termsg connect`) stops it, closes
  its local server and saves nothing; so does a login that fails or is refused in the browser.
- The OAuth logins receive the browser's answer on a one-time server on `127.0.0.1` or `localhost`, protected
  by PKCE (S256) and a random `state`. The tokens go to the keychain like typed secrets and are never shown
  or written to `termsg.log`.
- termsg opens the address with `open` (macOS), `xdg-open` (Linux) or `cmd /c start` (Windows). Set
  `TERMSG_BROWSER` to a command to use instead; it gets the address as its last argument.

| Service                        | Browser login                                                                                                                                                                                                                                                                      | What you register once                                                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Slack                          | [OAuth v2 with PKCE](https://docs.slack.dev/authentication/using-pkce), user scopes only                                                                                                                                                                                           | a new Slack app created from [`docs/services/slack-app-manifest.yml`](docs/services/slack-app-manifest.yml), which sets the redirect URL `http://localhost:47615/slack/callback` and turns PKCE on (do not reuse an existing app); its Client ID |
| Email: Gmail                   | [Google OAuth for installed apps](https://developers.google.com/identity/protocols/oauth2/native-app), loopback redirect, PKCE                                                                                                                                                     | a Google Cloud OAuth client of type Desktop app; its Client ID and Client Secret                                                                                                                                                                 |
| Email: Outlook / Microsoft 365 | [Microsoft identity platform](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth), public client, IMAP and SMTP through XOAUTH2 (`IMAP.AccessAsUser.All`, `SMTP.Send`, `offline_access`) | an app registration with the mobile and desktop redirect `http://localhost`; its Client ID                                                                                                                                                       |
| Instagram                      | a browser window on instagram.com; termsg keeps that session's cookies (`sessionid`, `csrftoken`, `ds_user_id`) instead of you copying them                                                                                                                                        | nothing                                                                                                                                                                                                                                          |

The first browser login of a provider asks `<provider> 앱 Client ID` once (Google also an optional
`Client Secret`), with a line saying where it comes from, and saves it in the config with the successful
connect; a cancelled or failed login saves nothing. These values identify your app and are not secrets
(Google calls Desktop apps public clients that cannot keep secrets confidential). You can also write them yourself:

```json
{
  "oauth": {
    "slack": { "clientId": "..." },
    "google": { "clientId": "...", "clientSecret": "..." },
    "microsoft": { "clientId": "..." }
  },
  "browserPath": "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"
}
```

`browserPath` picks the browser the Instagram login opens. `userAgent` is what logins that talk to a service
the way a browser does send; without it they use a current desktop Chrome string. termsg keeps `oauth`,
`browserPath` and `userAgent` as written when it saves the config, and a refreshed token is saved back to the
keychain as the service rotates it.

On macOS, Slack and Discord also offer `맥에 로그인된 앱에서 가져오기`: when you are already signed in to the Slack or
Discord desktop app (or to one in a Chromium-family browser), termsg imports that login instead of signing in
again. It reads the app's stored session read-only, decrypts the secret with the app's keychain key (macOS shows
a "Safe Storage" prompt, which you allow), changes nothing in the app or your browser profile, and then stores
and behaves exactly like the other session logins. See [Slack](docs/services/slack.md) and
[Discord](docs/services/discord.md) for what it reads and the risks.

No browser login:

- Discord: a bot token comes from the developer portal, and Discord OAuth cannot grant access to your DMs
  (`messages.read` is RPC-only for approved partners).
- KakaoTalk: there is no login; termsg drives the KakaoTalk for Mac app you are signed in to.
- SMS / iMessage: there is no login; termsg reads the Messages database on this Mac.

## Editor keys

Like omo, Enter sends and Shift+Enter starts a new line; the lines go out as one message.

| Key                                   | Does                                        |
| ------------------------------------- | ------------------------------------------- |
| Enter, Ctrl+Enter                     | send the whole input                        |
| Shift+Enter, Alt/Option+Enter, Ctrl+J | new line                                    |
| `\` then Enter                        | new line, for terminals without Shift+Enter |
| Backspace at the start of a line      | join it with the line above                 |
| Home / End, Ctrl+A / Ctrl+E           | start / end of the current line             |

Typing `/` lists the matching commands under the editor, like omo. The list filters on the word after `/`,
Korean or English (`/ㅋ`, `/카` and `/ka` all find `/카톡`), and after a command word and a space it shows that
command's usage instead. After a service word and a space it lists that service's chats, newest first, whose
names contain what follows (`/카톡 엄` finds `엄마`, `/kakao 대학` finds `대학동기방`). A service whose chats termsg has not seen yet
is loaded once in the background and shows `불러오는 중…` until then, or `불러오지 못했어요`; after a failure only
opening it with `/<service>` loads it again.

| Key while the list is open | Does                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| ↑ / ↓                      | move the selection (it wraps at both ends)                                                             |
| Enter                      | run the selected command or open the selected chat; a command that needs a word (`/검색`) is filled in |
| Tab                        | fill in the selected command and a space, or the selected chat's name                                  |
| Esc                        | close the list until the text changes                                                                  |

With the list closed, ↑ / ↓ recall your earlier lines. PageUp / PageDown always scroll the fullscreen
transcript. Enter while the list shows `일치하는 명령 없음` or `일치하는 대화 없음` sends the text as typed.

termsg turns on the kitty keyboard protocol in terminals that support it (kitty, Ghostty, WezTerm, iTerm2,
foot, ...), which is what lets them report Shift+Enter, and turns it off again on every way out. A paste goes
into the editor with its line breaks and is sent only when you press Enter.

## Input rules

| You type            | Meaning                                                                       |
| ------------------- | ----------------------------------------------------------------------------- |
| plain text          | in a chat: send it; in a list: pick the chat by number or name                |
| `/<command>`        | run a command (case-insensitive; Korean and English are the same)             |
| `/<service> <chat>` | open that chat (`/카톡 엄마`); several matches list them, none shows the list |
| `//text`            | send the text `/text`                                                         |

Text and `//text` may span several lines. A command must fit on one line; a command with a line break
only shows `명령은 한 줄로 입력하세요`.

In `/<service> <chat>` an exact chat name wins over a list number, so `/카톡 2024` opens the chat named `2024`,
and KakaoTalk rooms sharing a name are told apart by the ` (2)`, ` (3)` … their rows show.

| Command (Korean / English)                       | Does                           |
| ------------------------------------------------ | ------------------------------ |
| `/문자` / `/sms`, `/imessage`                    | iMessage / SMS chats           |
| `/슬랙` / `/slack`                               | Slack chats                    |
| `/메일` / `/mail`, `/email`                      | email chats                    |
| `/디코` / `/discord`                             | Discord chats                  |
| `/카톡` / `/kakao`, `/kakaotalk`                 | KakaoTalk chats                |
| `/인스타` / `/instagram`, `/ig`                  | Instagram chats                |
| `/검색 <query>` / `/search <query>`              | search messages                |
| `/이전 [n]` / `/older`, `/+n`                    | older messages in a chat       |
| `/다음 [n]` / `/newer`, `/-n`                    | newer messages in a chat       |
| `/뒤로` / `/back`                                | back to the list               |
| `/홈` / `/home`                                  | all chats (home)               |
| `/연결 [service]` / `/connect`, `/login`         | service status, or connect one |
| `/연결해제 <service>` / `/disconnect`, `/logout` | disconnect a service           |
| `/취소` / `/cancel`                              | leave a `/연결` flow           |
| `/도움` / `/help`                                | help                           |
| `/종료` / `/quit`                                | quit                           |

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
  in its chat windows are visible, so `/이전` ends there with `더 이전 대화가 없어요 (카톡은 창에 불러온 메시지까지만
  볼 수 있어요)`. KakaoTalk keeps one PC session: signing in on another PC signs this Mac out.
- Discord returns at most 100 messages per page, the same as the largest `/이전` count, so no page is cut short.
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
`bun scripts/qa/terminal-capture.ts --out <dir> --cols 100 --rows 30 --line /카톡 --resize 60x30 --resize 100x30 --quit /종료 -- bun src/main.ts --demo`
runs the command in a real PTY of that size and plays the steps in the order given: `--line` (typed, then
Enter), `--type` (typed only), `--key` (`pageup`, `pagedown`, `enter`, `shift-enter`, `up`, `down`, `tab`, `esc`), `--paste` (a bracketed
paste) and `--resize`. Then it types `--quit` and each `--after-quit` with Enter, and writes one
`NN-<step>.png` and `.txt` per step, plus `exit-scrollback` with the whole buffer after the exit. `--kitty`
answers the kitty keyboard protocol query like a supporting terminal and writes `kitty.txt` with how often the
protocol was pushed and popped.
`bun scripts/qa/keychain-connect.ts` runs connect, status and disconnect against the real keychain
with a test-only service and the `termsg-qa` keychain service, then removes what it created.
`--until <text>` waits until the output shows `text` and captures right away, for a screen that keeps
redrawing such as a spinner; the step before it is not captured on its own.
`TERMSG_BROWSER="bun scripts/qa/browser-login-open.ts" bun scripts/qa/browser-login.ts` runs the TUI with a
test-only Slack definition whose browser login goes to a mock OAuth server on `127.0.0.1`, a memory store and
a temporary config, and prints what was saved (keys only) after it exits.
`bun scripts/qa/imessage-fixture.ts <dir>` writes a small iMessage `chat.db` into `<dir>` and prints its path, to
type into `/연결 문자` instead of the real `~/Library/Messages/chat.db` (never leave that field empty in evidence).

Git conventions: [docs/contributing/git](docs/contributing/git/)
