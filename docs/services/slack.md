# Slack

termsg uses Slack as you, through a user token from your own internal Slack app.
Messages you send are posted as your account, not as a bot.

| Field       | Token                        | Required | Used for                            |
| ----------- | ---------------------------- | -------- | ----------------------------------- |
| `userToken` | User OAuth Token, `xoxp-...` | yes      | chats, history, send, search, names |
| `appToken`  | App-Level Token, `xapp-...`  | no       | realtime messages over Socket Mode  |

Without an app token, termsg polls the open chat every 5 seconds and reloads the chat list each time you open Slack.

Internal custom apps keep the normal `conversations.history` limits; the
[2025 rate-limit change](https://docs.slack.dev/changelog/2025/05/29/rate-limit-changes-for-non-marketplace-apps)
applies only to commercially distributed non-Marketplace apps.

## 1. Create a new app from the manifest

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

## 2. Connect

Run `/연결 슬랙` (or `termsg connect slack`) and pick `로그인 방법`:

- **브라우저** (default): termsg asks the Client ID if it has none, opens Slack's approval page, and waits on
  `localhost:47615` for the redirect. Approve the app, and termsg receives your user token (`xoxp-`) itself.
  Workspaces that require admin approval send the request to an admin first. Another program on port 47615
  stops the login with a notice; close it and try again. `/취소` stops the wait.
- **직접 입력**: install the app (**Install App > Install to Workspace**) and paste
  **OAuth & Permissions > OAuth Tokens > User OAuth Token** (starts with `xoxp-`).

Either way termsg then asks the optional `appToken`. The browser login does not replace it: realtime still
needs the `xapp-` App-Level Token you created in step 1. Without it, termsg polls as described above.

termsg checks the user token with `auth.test` and, when given, the app token by opening a Socket Mode connection.
Both tokens are secrets: anyone holding the user token can read and post as you.

## What termsg shows

- Chats: every public and private channel you are a member of (`#name`), your DMs (the other person's name), and group DMs; archived channels are hidden.
- Messages: the channel history, newest page first, with sender names from `users.info`; edits and deletions are not shown as separate messages.
- Search: Slack's `search.messages`, newest first.

## Owner live-test checklist

Run these once with your real workspace and report anything that fails.

1. Connect with `브라우저` and only the user token. Expect Slack's approval page for your new app, then your name and workspace as the account.
   If it fails, report the error kind shown (`auth` or `permission`) and the scopes listed on **OAuth & Permissions**.
2. Open Slack in termsg. Expect your joined channels as `#name`, DMs by person name, and no archived or unjoined channels.
   Report any missing or extra chat and its type (public, private, DM, group DM).
3. Open a busy channel and page back. Expect messages oldest first with correct sender names and times.
4. Send a message to a DM with yourself or a test channel. Expect it in Slack under your own name, not a bot.
5. Search for a word you know exists. Expect matching messages with their channels.
6. Without an app token, have someone message the open chat. Expect it within about 5 seconds.
7. Add the app token and reconnect. Have someone message any joined channel or DM. Expect it immediately.
   If nothing arrives, check that Socket Mode is on and the four `message.*` user events are subscribed, then report what you saw.
8. Report any `rate_limited` error with the action you were doing.
