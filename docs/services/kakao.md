# KakaoTalk (`/카톡`, `/kakao`, `/kakaotalk`)

termsg reads, watches and sends KakaoTalk personal chats by driving the official
**KakaoTalk for Mac** app through the macOS Accessibility (AX) API.
It never logs in on its own, never speaks Kakao's protocol and never reads KakaoTalk's database:
everything it sees is what the app you are signed into shows.

## Permissions

- **Accessibility**: allow the terminal app that runs termsg (Terminal, iTerm2, Ghostty, …) in
  System Settings > Privacy & Security > Accessibility. Without it every KakaoTalk command fails
  with a `permission` error. termsg never opens the permission prompt itself.
- No credentials are stored for KakaoTalk; the connect flow only verifies that the app is usable.

## How it works

- **Chat list**: the main window (`카카오톡`) is read for each row's name, preview, time and unread count.
  KakaoTalk leaves `AXWindows` empty, so windows are found through the focused and main window and
  remembered while they stay open. When the chat list window cannot be found, termsg presses
  창 > 채팅 in KakaoTalk's menu bar to show it again.
- **Chat ids** are local: the room title, with ` (2)`, ` (3)` … for later rows that share a title.
  termsg shows those rooms with the same suffix, so `/카톡 X (2)` opens the second one.
  They are kept in `chat-ids.json` in this service's state directory. The suffixes follow the order
  of the rows in the chat list, which changes as chats get new messages, so `X (2)` names "the second
  `X` row" and can point at a different room after the list reorders.
- **Opening a chat**: chat rows ignore clicks through AX, so termsg types the name into the chat list
  search (`AXSelectedText`), opens the row's context menu (`AXShowMenu`) and presses `채팅방 열기`.
  The menu appears only while KakaoTalk is in front, so termsg brings KakaoTalk forward for that moment
  and then gives the front back to the app you were using. An opened chat window stays open, so later
  reads and sends cause no visible change.
- **Windows of chats sharing a title**: window titles do not say which of two same-titled rooms they
  show, so termsg remembers the window that appeared when it opened each chat and uses only that one.
  A window with a shared title that termsg did not open itself (for example one you opened by hand) is
  never guessed: reads fail with `unavailable` and sends with `not_sent` until you close it.
- **Reading**: a bubble closer to the window's right edge is yours; rows with near-equal margins are
  separators (dates, notices). Photos and emoticons show as `[사진/이모티콘]`.
- **Sending**: the text goes into the chat window's composer and 전송 (or Return) is pressed. termsg then
  checks the chat: a new outgoing bubble with the text, or a composer KakaoTalk emptied, means sent.
  Otherwise the send fails with `not_sent` (the text stayed in the composer and was cleared) or
  `uncertain` (check the chat yourself). termsg never resends on its own, and it refuses to overwrite a
  draft already in the composer.
- **Watching**: every 2 seconds termsg compares a few cheap values: the chat list's row count, the
  labels of its top 3 rows, and each open chat window's row count. Windows are classified once and
  their transcript table and composer are remembered. Only a window whose row count changed has its
  last 25 rows walked, and the chat list is parsed only when its top changed (and at least every
  30 seconds, for chats that do not move to the top, such as below pinned ones).
  Chats without an open window report their list preview when their unread count grows.
  With 3 or more pinned chats, a new message in an unpinned chat without an open window may show up
  only at that periodic re-parse, up to about 30 seconds late.
  A failure (for example a locked screen) is reported once when it starts; recovery is silent.
- **Message ids** come from the bubble's direction, text, shown clock minute and the day of the date row
  above it, numbered when the same text repeats within a minute, so a watched message keeps its id in later
  reads. A read that starts below every date row it has seen walks up once to the nearest one; only a
  transcript with no date row at all gives ids without a day. A page of history walks back from the end
  only as far as it needs.

## Limits

- KakaoTalk for Mac must be **running and signed in**, with its chat list window available.
- KakaoTalk keeps **one PC session** (Mac or Windows) signed in at a time; signing in elsewhere signs
  this Mac out, and termsg stops working until you sign in again.
- **Screen lock** stops it: macOS answers no AX requests from other apps while the screen is locked, so
  every command fails with `unavailable` until you unlock. Keeping the display awake (for example
  `caffeinate -d`) avoids the display-off lock.
- Only messages **loaded in the chat window** are visible; older history needs scrolling in KakaoTalk.
  A history page asked for before a message that has left the loaded window comes back empty, so `/이전`
  ends there with `더 이전 대화가 없어요 (카톡은 창에 불러온 메시지까지만 볼 수 있어요)`.
- Bubbles of about 500+ characters are **folded** by KakaoTalk; termsg shows the folded text ending in `…`.
- Two rooms with the same title get ids by their order in the chat list, which can swap when the list reorders.
- Identical bubbles (same direction and text) within one minute that straddle the top of the 25-row watch
  window can get their numbering shifted, so a watched one may carry a different id than a later full read
  (rare).
- UI changes in a KakaoTalk update can break selectors. All of them live in
  `src/services/kakao/ax-map.ts`.

## Risk

This is **unofficial automation** of the KakaoTalk app. It sends nothing on its own and imitates no
protocol, but Kakao decides how it treats automated use of its app, including account restrictions.
Keep the volume low.

## Reporting a structure mismatch

```sh
bun run kakao:dump            # writes kakao-ax-dump-<time>.txt in the current directory
bun run kakao:dump out.txt    # or to a file you name
```

The dump lists the open KakaoTalk windows' AX tree (role, subrole, identifier, title, description,
the first 12 characters of each value, and frame), up to 4,000 nodes. Message bubbles and the composer
(text areas and text fields) are listed without their text. It still contains chat names and short
label snippets such as list previews, so review or trim it before sharing.

## Owner live-test checklist

Run these on the Mac where KakaoTalk is signed in, with the terminal allowed under Accessibility.

1. Connect KakaoTalk in termsg: it should report the account (`카카오톡` or `KakaoTalk`).
   If it fails, report the error kind and message.
2. `/카톡`: the chat list matches KakaoTalk's (names without `팀채팅, ` / `오픈채팅, ` prefixes, unread counts, previews).
   If rows are missing or names are wrong, attach a `bun run kakao:dump` file.
3. Open a chat whose window is closed: KakaoTalk should come forward briefly, the chat window should
   open, and the previously front app should return to the front. Report if the front app was not restored
   or the chat did not open.
4. Read the opened chat: your messages are marked as yours, others' carry their names, date separators
   are not shown as messages. Report any message on the wrong side with a dump.
5. Send a short message to a chat with yourself (나와의 채팅): it should appear once and be reported as sent.
   If it reports `not_sent` or `uncertain`, check KakaoTalk before trying again and report what you saw.
6. Leave termsg running and receive a message in an open chat and in a closed one: both should appear
   within a few seconds.
7. Lock the screen, unlock it, and check that termsg reported `unavailable` while locked and works again after.
