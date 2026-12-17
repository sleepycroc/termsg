# Instagram

termsg reads and sends your personal Instagram DMs by reusing a logged-in browser session's cookies.
It never asks for or stores your password: you type it into Instagram's own page in a browser.

## Why this approach

- The official Instagram Messaging API serves only business and creator accounts after Meta review, so it cannot read a personal inbox.
- Logging in to the private mobile API with a password triggers security checkpoints and would mean storing the password.
- termsg instead sends your browser's session cookies to the Direct v2 REST endpoints on `https://i.instagram.com`,
  presenting the Android app's request profile (user agent, `X-IG-App-ID`, `X-IG-Capabilities`, `X-IG-Connection-Type`).
  The profile lives in one place, `src/services/instagram/profile.ts`, so it can be adjusted after the live test.
- The browser itself does DMs through GraphQL with rotating `doc_id`s, which changes too often to depend on.
  Whether browser cookies are accepted by the mobile profile is the first thing the live test checks.

## Risk

This is unofficial. Instagram may ask you to log in again, show a security challenge, or restrict the account.
termsg polls slowly (inbox every 30 s plus jitter, the open chat every 10 s, doubling the delay after a `429`),
and it never resends a message by itself.

## Log in with a browser

`/연결 인스타` (or `termsg connect instagram`) asks `로그인 방법`; `브라우저`, the default on Enter, does the rest:

1. termsg starts a Chromium-family browser with a fresh temporary profile and opens Instagram's login page
   (`https://www.instagram.com/accounts/login/`) in it through the browser's DevTools protocol. Your own browser
   profile, its cookies and its open windows are never touched.
2. Log in there, including two-factor or a security check if Instagram asks for one.
3. Once `sessionid`, `csrftoken` and `ds_user_id` are all set for `instagram.com`, termsg reads them through
   the browser's DevTools protocol (checking about once a second), closes the window, deletes the temporary
   profile, and continues exactly as with typed cookies (the inbox check and the risk notice).

While it waits, termsg prints `브라우저에서 로그인하세요.`. `/취소` (or Esc), or closing the login window before you
have logged in, stops it with nothing saved; closing the window shows `로그인을 취소했어요`.

The browser is `browserPath` from `config.json` when set (see the [README](../../README.md#브라우저-로그인)), otherwise
the first one installed of:

- macOS, in `/Applications`, then `~/Applications`: Google Chrome, Chromium, Brave Browser, Microsoft Edge, Arc,
  Aside, Vivaldi. Dia is not used: it does not open DevTools for a temporary profile.

Aside starts a new profile with its own onboarding screen and can take 10 to 25 seconds before its window is
ready and the login page appears. termsg opens the login page as a separate tab instead of passing it on the command line, so the onboarding
screen does not hold it back; you can leave the onboarding tab as it is, and closing it does not cancel the login.
Only closing the Instagram tab (or the whole window) does.

- Linux, on `PATH`: `google-chrome`, `chromium`, `chromium-browser`, `brave-browser`, `microsoft-edge`.

With none of them, the login asks you to set `browserPath` to a browser executable, for example
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`. The temporary profiles live in `login-profiles/` inside termsg's Instagram state directory. If termsg is killed
while the window is open, the next browser login removes the profiles left there once no browser uses them.
If the browser does not open the temporary profile
within 10 seconds, the login stops with `<browser>가 임시 프로필로 열리지 않았어요`; pick another one with `browserPath`
or use `직접 입력`.

## Copy the three cookies

`직접 입력` asks for the cookies by hand. Use a desktop browser where you are logged in to <https://www.instagram.com>.

1. Open Instagram, then the developer tools (`Cmd+Option+I` on macOS, `F12` elsewhere).
2. Chrome/Edge/Arc: **Application > Storage > Cookies > https://www.instagram.com**.
   Firefox: **Storage > Cookies > https://www.instagram.com**. Safari: enable the Develop menu first, then **Storage > Cookies**.
3. Copy the **Value** column (only the value, no name, no `;`) of:

| termsg field | Cookie       | Looks like                            |
| ------------ | ------------ | ------------------------------------- |
| `sessionid`  | `sessionid`  | `1234567890%3AAbCdEf...%3A12%3A...`   |
| `csrftoken`  | `csrftoken`  | 32 letters and digits                 |
| `ds_user_id` | `ds_user_id` | your numeric account id, `1234567890` |

Paste them into termsg's Instagram connect screen. Keep `sessionid` exactly as shown, including any `%3A`.
`sessionid` and `csrftoken` are secrets: anyone holding them is logged in as you.
Logging out of Instagram in that browser ends the session, so later reconnect with fresh cookies.

termsg checks the cookies by loading the first page of your inbox and shows your username as the account.
A stable random device id (`_uuid`) is created once and kept in termsg's Instagram state directory.

## What termsg shows

- Chats: the newest inbox threads (up to 100), titled by the thread name or the other person's username.
  Unread is shown as 1 for a thread Instagram marks unread.
- Messages: text as written; other items as labels such as `[사진]`, `[동영상]`, `[링크] ...`, `[게시물]`, `[릴스]`,
  `[스토리]`, `[음성 메시지]`, `[GIF]`, `[좋아요]`, and `[지원하지 않는 메시지]` for anything unknown.
- Search: matches the titles and recent message text of chats termsg has already loaded; there is no server search.
- Send: text only. A send counts as sent only when Instagram answers `status=ok` with a `payload.item_id`.

## Owner live-test checklist

Run these once with your own account and report anything that fails, with the error text termsg shows.

1. Connect with `브라우저` (or with the three cookies). Expect your Instagram username as the account.
   With `브라우저`, also report which browser opened, and whether the window closed by itself after the login.
   - `login_required`: the mobile profile rejected the browser cookies. Report it; this is the main open question.
   - `checkpoint_required` or `challenge_required`: Instagram wants a security check. Open Instagram in the browser, pass the check, copy fresh cookies, reconnect, and report that it happened.
   - HTTP `400` or `403`: report the status and the `message` text shown after it.
2. Open Instagram in termsg. Expect your recent DM threads with the right names, newest first. Report missing or misnamed threads.
3. Open a long thread and page back. Expect older messages in order, photos and videos as `[사진]` / `[동영상]`.
   Report any item shown as `[지원하지 않는 메시지]` and what it really was.
4. Send a short text to a test account or a friend who expects it. Expect it to appear once in the Instagram app.
   If termsg reports the send as uncertain because the answer had no `payload.item_id`, report that and check the app before sending again.
5. Have someone message you while the chat is open. Expect it within about 10 seconds; in another chat, within about 40 seconds.
6. Leave termsg running for an hour. Report any `rate_limited` errors, a `checkpoint_required` / `login_required` that appears later, or warnings from Instagram in the app.
