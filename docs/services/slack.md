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

## 1. Create the app from a manifest

1. Open <https://api.slack.com/apps>, choose **Create New App > From a manifest**, and pick your workspace.
2. Paste this manifest (YAML) and create the app:

```yaml
display_information:
  name: termsg
  description: Personal terminal client
oauth_config:
  scopes:
    user:
      - channels:read
      - channels:history
      - groups:read
      - groups:history
      - im:read
      - im:history
      - mpim:read
      - mpim:history
      - chat:write
      - search:read
      - users:read
settings:
  event_subscriptions:
    user_events:
      - message.channels
      - message.groups
      - message.im
      - message.mpim
  interactivity:
    is_enabled: false
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false
```

## 2. Install it and copy the tokens

1. **Install App > Install to Workspace**, then allow the requested permissions.
   Workspaces that require admin approval send the request to an admin first.
2. `userToken`: **OAuth & Permissions > OAuth Tokens > User OAuth Token** (starts with `xoxp-`).
3. `appToken` (optional, for realtime): **Basic Information > App-Level Tokens > Generate Token and Scopes**,
   add the `connections:write` scope, generate, and copy the token (starts with `xapp-`).

Paste both into termsg's Slack connect screen. termsg checks the user token with `auth.test`
and, when given, the app token by opening a Socket Mode connection.
Both tokens are secrets: anyone holding the user token can read and post as you.

## What termsg shows

- Chats: every public and private channel you are a member of (`#name`), your DMs (the other person's name), and group DMs; archived channels are hidden.
- Messages: the channel history, newest page first, with sender names from `users.info`; edits and deletions are not shown as separate messages.
- Search: Slack's `search.messages`, newest first.

## Owner live-test checklist

Run these once with your real workspace and report anything that fails.

1. Connect with only the user token. Expect your name and workspace as the account.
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
