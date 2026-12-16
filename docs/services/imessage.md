# iMessage / SMS (`문자`, `sms`, `imessage`)

termsg reads, watches and sends iMessage and SMS through the Messages app on this Mac.
No login is needed; the adapter uses what Messages already has.

## How it works

- **Read**: `~/Library/Messages/chat.db` is opened read-only with `bun:sqlite`.
  Chats come from `chat` (+ `chat_handle_join`, `handle`); messages from `message` through `chat_message_join`.
  Chat ids are the Messages guids (`iMessage;-;…`, `SMS;-;…`, `any;-;…`, `…;+;…` for groups).
- **Text**: when `message.text` is empty, the text is decoded from the `attributedBody` typedstream blob.
- **Names**: handles are matched against the local Contacts databases
  (`~/Library/Application Support/AddressBook/**/AddressBook-v22.abcddb`, read-only).
  Phone numbers match on their last 10 digits, so `+82 10-1234-5678` and `010-1234-5678` are the same person;
  emails match case-insensitively. Unknown handles show as-is.
- **Incoming**: while a chat view is subscribed, `MAX(ROWID)` is polled every 2 seconds and newer rows are shown.
- **Send**: `osascript` runs `tell application "Messages" to send (item 1 of argv) to chat id (item 2 of argv)`.
  The text and chat guid are passed as arguments, never pasted into the script.
- **Search**: `LIKE` over `message.text`, plus the decoded text of the newest 5000 rows that only have `attributedBody`.

## Settings

| Field    | Required | Meaning                                                                            |
| -------- | -------- | ---------------------------------------------------------------------------------- |
| `dbPath` | no       | Another `chat.db` to read (for testing). Empty means `~/Library/Messages/chat.db`. |

## Permissions

| Permission            | Why                                       | Where                                                                               |
| --------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------- |
| Full Disk Access      | read `chat.db` and the Contacts databases | System Settings > Privacy & Security > Full Disk Access, add your terminal app      |
| Automation > Messages | send messages                             | asked on the first send; later in System Settings > Privacy & Security > Automation |

Without Full Disk Access, connecting fails with a `permission` error that names the settings path.
A denied Automation prompt makes sending fail with `permission` (AppleScript error `-1743`).

## Limits

- macOS only, and only with the Messages app signed in. SMS needs iPhone Text Message Forwarding.
- Attachments, reactions and effects are not shown; a message with only an attachment shows as empty text.
- Sending to a chat that has never existed in Messages is not supported; start the chat in Messages first.
- After a send, termsg looks for the new row in `chat.db`; if Messages has not written it yet,
  the message is shown with a temporary id and the real row arrives through polling.
- Unread counts come from `message.is_read`; termsg does not mark messages as read.

## Owner live-test checklist

1. Give your terminal Full Disk Access, restart it, then connect `/문자`.
   Report: the error text if connecting fails.
2. The chat list shows your recent iMessage and SMS chats with contact names (e.g. `엄마`), newest first.
   Report: chats that are missing or show a raw number although the contact exists.
3. Open a chat: messages are in order with correct times, including recent ones from iOS 16+ (often stored only in `attributedBody`).
   Report: messages with empty or garbled text, and their approximate time.
4. Send yourself a message from another device: it appears within about 2 seconds.
5. Send a short message to yourself (or a test contact) from termsg; allow the Automation prompt.
   Report: the error kind and text if it fails, and whether the message showed twice.
6. Search for a word you know is in a recent message.
   Report: missing hits.
