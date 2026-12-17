# Mail

Service id `mail`, commands `/메일`, `/mail`, `/email`.
termsg treats email like a messenger: one chat per correspondent, built from the recent mail in INBOX and in the
`\Sent` mailbox. It reads over IMAP (with IDLE for new mail) and sends plain text over SMTP.

## What you enter

| Field                  | Required | Notes                                                                                           |
| ---------------------- | -------- | ----------------------------------------------------------------------------------------------- |
| `address`              | yes      | Your full address; it picks the server preset.                                                  |
| `password`             | yes\*    | An **app password**, not your login password (see below). Stored as a secret.                   |
| `imapHost`, `imapPort` | no       | Only for a provider without a preset. Port defaults to 993 (TLS).                               |
| `smtpHost`, `smtpPort` | no       | Only for a provider without a preset. Port defaults to 465 (TLS); other ports require STARTTLS. |

\* Not asked after a browser login (below), and neither are the hosts and ports: the preset supplies them. Connecting checks the login on both IMAP and SMTP before the account
is saved.

## Presets

| Domains                                     | IMAP                      | SMTP                                 |
| ------------------------------------------- | ------------------------- | ------------------------------------ |
| gmail.com, googlemail.com                   | imap.gmail.com:993        | smtp.gmail.com:465                   |
| naver.com                                   | imap.naver.com:993        | smtp.naver.com:465                   |
| daum.net, hanmail.net                       | imap.daum.net:993         | smtp.daum.net:465                    |
| kakao.com                                   | imap.kakao.com:993        | smtp.kakao.com:465                   |
| outlook.com, hotmail.com, live.com, msn.com | outlook.office365.com:993 | smtp-mail.outlook.com:587 (STARTTLS) |
| icloud.com, me.com, mac.com                 | imap.mail.me.com:993      | smtp.mail.me.com:587 (STARTTLS)      |

A host of `localhost`, `127.0.0.1` or `::1` (a local bridge) is used without certificate checks.

## Browser login (Gmail and Outlook)

For an address at gmail.com, googlemail.com, outlook.com, hotmail.com, live.com or msn.com, `/연결 메일` asks
**로그인 방법** right after the address. **브라우저** (the default) opens the provider's sign-in page and needs no
app password; **직접 입력** asks the app password as before. Every other address asks the app password and no
login method.

The browser login uses your own OAuth app, registered once per provider (below). The first browser login asks
its Client ID (and, for Google, the optional Client Secret) and keeps them in `config.json` under
`oauth.google` or `oauth.microsoft`:

```json
{ "oauth": { "google": { "clientId": "…apps.googleusercontent.com", "clientSecret": "…" } } }
```

After the login termsg stores `authMethod` (`google` or `microsoft`) in `config.json` and the refresh token as
a secret, in place of a password. It trades the refresh token for short-lived access tokens, kept in memory and
renewed a minute before they end or once after the server refuses one, and signs in to IMAP and SMTP with XOAUTH2.
When the provider sends a new refresh token (Microsoft rotates them) the stored one is replaced. If the refresh
token stops working, the connection fails with a login error: run `/연결 메일` again.
A config written before browser logins has no `authMethod` and keeps using its app password.

### Google Cloud (Gmail)

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project and enable the **Gmail API**.
2. Configure the OAuth consent screen (Google Auth Platform → Branding / Audience) with the user type
   **External**, and add the scope `https://mail.google.com/` under Data Access.
3. While the app's publishing status is **Testing**, add your own Gmail address under **Test users**;
   only test users can sign in.
4. Under Clients, create an OAuth client of type **Desktop app**. Copy its Client ID and Client Secret.
   Desktop clients accept any loopback redirect (`http://127.0.0.1:<port>`), so there is nothing to register.

In testing mode Google issues refresh tokens that **expire after 7 days**, so you will have to connect again
weekly until the app is published ([Google: refresh token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)).

### Microsoft Entra (Outlook.com, Hotmail, Live, MSN)

1. In the [Microsoft Entra admin center](https://entra.microsoft.com/), App registrations → **New registration**.
   Supported account types: **personal Microsoft accounts** (or "any organizational directory and personal
   Microsoft accounts").
2. Authentication → Add a platform → **Mobile and desktop applications**, with the custom redirect URI
   `http://localhost`. Under Advanced settings, set **Allow public client flows** to Yes. No client secret is used.
3. API permissions → Add a permission → APIs my organization uses → **Office 365 Exchange Online** (or the
   Outlook resource) → Delegated: `IMAP.AccessAsUser.All` and `SMTP.Send`; `offline_access` from Microsoft Graph.
4. Copy the **Application (client) ID**.

termsg asks for `offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send`
([Microsoft: OAuth for IMAP and SMTP](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)).

### Not yet: custom domains

Google Workspace and Microsoft 365 addresses on your own domain keep the app password for now (and need
`imapHost`/`smtpHost`). A browser login for them is a follow-up.

## App passwords and enabling IMAP

- **Gmail**: turn on 2-Step Verification, then create an app password at Google Account → Security →
  App passwords. IMAP is always on for Gmail.
- **Naver**: Mail → Settings (환경설정) → POP3/IMAP 설정 → enable IMAP/SMTP. With 2-step verification on,
  create an app password at Naver ID → 보안설정 → 2단계 인증 → 애플리케이션 비밀번호.
- **Daum / Kakao mail**: Mail → Settings (환경설정) → IMAP/POP3 → enable IMAP. With 2-step verification
  (Kakao account) on, create an app password in the Kakao account security settings.
- **Outlook.com / Hotmail**: Settings → Mail → Forwarding and IMAP → allow IMAP. Create an app password at
  account.microsoft.com → Security → Advanced security options (needs two-step verification).
  Microsoft has been retiring password-based IMAP/SMTP for personal accounts in favour of OAuth;
  if the login is refused with a correct app password, use the browser login instead.
- **iCloud**: create an app-specific password at account.apple.com → Sign-In and Security →
  App-Specific Passwords. IMAP is always on.

## Behaviour

- **Chats**: the newest 200 messages of INBOX and of `\Sent` are grouped by the other party's address
  (for mail you sent: the first recipient that is not you). The title is their display name, or the address.
  Unread counts the INBOX mail without `\Seen`.
- **Messages**: a message's text is its subject line, then the plain-text body
  (HTML converted to text when there is no plain part), with the quoted previous mail cut off.
- **Sending**: in a chat with earlier mail, the reply uses `Re: <subject>` with `In-Reply-To` and `References`;
  a first mail takes its subject from the first line. A copy is appended to Sent unless the server files
  it itself (Gmail).
- **New mail**: an IDLE connection stays on INBOX and new mail shows up live.
- **Search**: IMAP `SEARCH TEXT` on INBOX and Sent; Gmail uses `X-GM-RAW` (Gmail search syntax).

## Owner live-test checklist

Use an account that has a little real mail, ideally Gmail plus one non-Gmail provider.

1. Connect with an app password. Expected: the account is saved. A wrong password must fail with a login
   error, not a crash. Report the error text if a correct app password is refused.
   Then connect a Gmail and an Outlook address with **브라우저** after registering the apps above. Expected:
   no password question, `● 연결됨 (<address>)`, and chats load. Report the error text if the consent page
   or the token exchange fails.
2. Open `/메일`. Expected: one chat per person you mailed with, newest first, with display names and unread counts
   that match the webmail. Report a person split into two chats or a missing Sent conversation.
3. Open a chat. Expected: received and sent mail interleaved by date, each starting with the subject,
   with no quoted history and no HTML tags. Report a message whose text is empty or full of markup.
4. Reply in that chat, then check in the webmail: subject `Re: …`, the reply sits in the same thread,
   and exactly one copy is in Sent (Gmail and non-Gmail). Report a duplicate or missing Sent copy.
5. Send mail to a new address with `/메일` and check the subject is your first line.
6. From another account, mail yourself while termsg is open. Expected: it appears within a few seconds
   without refreshing. Report if it only shows after reopening.
7. Search for a word from an old mail. Expected: the mail is found.
8. Leave termsg open for 30 minutes, then send yourself mail again. Report if new mail stops arriving.
