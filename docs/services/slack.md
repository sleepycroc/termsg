# Slack

termsg uses Slack as you. Messages you send are posted as your account, not as a bot.

`/연결 슬랙` (or `termsg connect slack`) offers five login methods:

| Method                                  | What you do                                                        | What termsg stores                                             |
| --------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------- |
| `이메일 코드` (default)                 | type your email, the code Slack emails, pick a workspace           | session token `xoxc-...`, the `d` cookie, the login User-Agent |
| `브라우저`                              | log in to Slack in a browser window                                | the same session values, read from that window                 |
| `맥에 로그인된 앱에서 가져오기` (macOS) | reuse the login from the signed-in Slack app or a Chromium browser | the same session values, read from that app or browser         |
| `공식 앱(OAuth)`                        | approve your own Slack app                                         | User OAuth Token `xoxp-...` (+ optional `xapp-...`)            |
| `직접 입력`                             | paste the tokens of your own Slack app                             | User OAuth Token `xoxp-...` (+ optional `xapp-...`)            |

`이메일 코드`, `브라우저`, and `맥에 로그인된 앱에서 가져오기` need no app registration. They use Slack's web-client
sign-in, which Slack does not document for third parties, so termsg first shows this notice and asks you to confirm:

> 비공식 방식이에요. 회사(Enterprise) 워크스페이스에서는 관리자에게 알림이 가거나 로그아웃될 수 있어요. 걱정되면 공식 앱(OAuth)을 고르세요

If your workspace is on an Enterprise plan with strict admins, pick `공식 앱(OAuth)`.

## Session login (`이메일 코드`, `브라우저`)

- **이메일 코드**: termsg asks your email, Slack emails you a code, you type it, and termsg lists the workspaces of that
  email (the first is preselected). One termsg Slack connection is one workspace; connecting another one replaces it.
  A workspace with two-factor authentication asks its 2FA code next.
- **CAPTCHA, SSO**: when Slack asks for a CAPTCHA, the whole login moves to `브라우저`; when the chosen workspace
  uses SSO, that workspace opens in `브라우저`.
- **브라우저**: a Chromium-family browser (or `config.json`'s `browserPath`) opens `https://slack.com/signin` on a fresh
  temporary profile; your own profile is never used. Log in as usual. termsg reads the session token from the
  Slack page and the `d` cookie of `slack.com`, then closes the window and deletes the profile.

termsg keeps the session token and the `d` cookie in the keychain, and the User-Agent and workspace domain in
`config.json`. Every call afterwards sends the same User-Agent as the login, because Slack signs a session out when
it changes. Nothing else is asked after a session login: realtime messages come over Slack's RTM WebSocket
(`rtm.connect`), which reconnects on `goodbye` and fetches what the open chat missed meanwhile.

When Slack ends the session (`invalid_auth`, `token_revoked`, `not_authed`), termsg shows
`슬랙이 다시 로그인하래요. /연결 슬랙 을 다시 해 주세요`; run `/연결 슬랙` again.

## Importing from the signed-in app (`맥에 로그인된 앱에서 가져오기`, macOS only)

If you are already signed in to the Slack desktop app, or to Slack in a Chromium-family browser, on this Mac,
this method reuses that login instead of asking you to sign in again. It is offered only on macOS and is
reimplemented from scratch; it does not use or depend on any third-party tool.

- **What it reads**: the session token (`xoxc-...`) from the app's `Local Storage` LevelDB under
  `~/Library/Application Support/Slack` (or, for a browser, that profile's `Local Storage/leveldb`), and the `d`
  cookie of `slack.com` from the same store's `Cookies` database. termsg reads a copy of the cookie database in
  memory and never opens, changes, or locks the app's files or your browser profile. The only request it makes
  is connect's `auth.test`.
- **The keychain prompt**: the `d` cookie is encrypted with a key kept in the login keychain, so macOS shows a
  "Slack Safe Storage" (or the browser's "… Safe Storage") access prompt. termsg explains this just before it
  appears; choose **Always Allow** or **Allow**.
- **Several workspaces**: when the app holds more than one signed-in workspace, termsg lists them and you pick
  one, the same way `이메일 코드` does.
- **Stored and behaves like a session login**: the same `xoxc-`/`d`/User-Agent values, the same RTM realtime,
  and the same `슬랙이 다시 로그인하래요…` message when the session ends.
- **If you deny the keychain prompt**: termsg stops with a clear Korean message and suggests `이메일 코드`,
  `브라우저`, `공식 앱(OAuth)` or `직접 입력` instead; nothing is saved.

## App login (`공식 앱(OAuth)`, `직접 입력`)

These use your own internal Slack app:

| Field       | Token                        | Required | Used for                            |
| ----------- | ---------------------------- | -------- | ----------------------------------- |
| `userToken` | User OAuth Token, `xoxp-...` | yes      | chats, history, send, search, names |
| `appToken`  | App-Level Token, `xapp-...`  | no       | realtime messages over Socket Mode  |

Without an app token, termsg polls the open chat every 5 seconds and reloads the chat list each time you open Slack.
A config holds either these tokens or a session, never both.

Internal custom apps keep the normal `conversations.history` limits; the
[2025 rate-limit change](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)
applies only to commercially distributed non-Marketplace apps.

### 1. Create a new app from the manifest

Create a **new** app for termsg; do not convert an existing one. The manifest turns PKCE on, which makes the app a
[public client permanently](https://docs.slack.dev/authentication/using-pkce#considerations).

1. Open <https://api.slack.com/apps>, choose **Create New App > From a manifest**, and pick your workspace.
2. Paste [`slack-app-manifest.yml`](slack-app-manifest.yml) and create the app. It requests user scopes only
   (desktop redirects cannot request bot scopes), registers the redirect URL `http://localhost:47615/slack/callback`,
   turns PKCE and Socket Mode on, and leaves token rotation off.
3. Copy the **Client ID** from **Basic Information > App Credentials**. termsg asks for it once and keeps it in
   `config.json` as `oauth.slack.clientId`. No client secret is needed.
4. Optional, for realtime: **Basic Information > App-Level Tokens > Generate Token and Scopes**,
   add the `connections:write` scope, generate, and keep the token (starts with `xapp-`).

### 2. Connect

Run `/연결 슬랙` and pick `로그인 방법`:

- **공식 앱(OAuth)**: termsg asks the Client ID if it has none, opens Slack's approval page, and waits on
  `localhost:47615` for the redirect. Approve the app, and termsg receives your user token (`xoxp-`) itself.
  Workspaces that require admin approval send the request to an admin first. Another program on port 47615
  stops the login with a notice; close it and try again. `/취소` stops the wait.
- **직접 입력**: install the app (**Install App > Install to Workspace**) and paste
  **OAuth & Permissions > OAuth Tokens > User OAuth Token** (starts with `xoxp-`).

Either way termsg then asks the optional `appToken`. The OAuth login does not replace it: realtime still
needs the `xapp-` App-Level Token you created in step 1. Without it, termsg polls as described above.
`직접 입력` needs the `xoxp-` token; an empty one fails the connect.

termsg checks the user token with `auth.test` and, when given, the app token by opening a Socket Mode connection.
Both tokens are secrets: anyone holding the user token can read and post as you.

## What termsg shows

- Chats: every public and private channel you are a member of (`#name`), your DMs (the other person's name), and group DMs; archived channels are hidden.
- Messages: the channel history, newest page first, with sender names from `users.info`; edits and deletions are not shown as separate messages.
- Search: Slack's `search.messages`, newest first.

## Owner live-test checklist

Run these once with your real workspace and report anything that fails.

1. Connect with `이메일 코드`: confirm the notice, type your email and the emailed code, pick your workspace. Expect your name and workspace as the account,
   and no Client ID or token prompt. Report the error shown if Slack refuses a step (and whether it asked for a CAPTCHA or SSO).
2. Disconnect, then connect with `브라우저`. Log in in the window that opens; expect it to close by itself and the same account.
3. Have someone message the open chat. Expect it immediately (RTM), without an app token.
4. Connect with `공식 앱(OAuth)` and only the user token. Expect Slack's approval page for your new app, then your name and workspace as the account.
   If it fails, report the error kind shown (`auth` or `permission`) and the scopes listed on **OAuth & Permissions**.
5. Open Slack in termsg. Expect your joined channels as `#name`, DMs by person name, and no archived or unjoined channels.
   Report any missing or extra chat and its type (public, private, DM, group DM).
6. Open a busy channel and page back. Expect messages oldest first with correct sender names and times.
7. Send a message to a DM with yourself or a test channel. Expect it in Slack under your own name, not a bot.
8. Search for a word you know exists. Expect matching messages with their channels.
9. With the OAuth user token and no app token, have someone message the open chat. Expect it within about 5 seconds.
10. Add the app token and reconnect. Have someone message any joined channel or DM. Expect it immediately.
    If nothing arrives, check that Socket Mode is on and the four `message.*` user events are subscribed, then report what you saw.
11. Report any `rate_limited` error with the action you were doing.
12. While signed in to the Slack desktop app, disconnect and connect with `맥에 로그인된 앱에서 가져오기`. Confirm the
    notice, allow the "Slack Safe Storage" keychain prompt, and (if several workspaces are signed in) pick one.
    Expect your name and workspace as the account, with no Client ID or token prompt. If you deny the keychain
    prompt, expect a clear message suggesting the other methods and nothing saved.
