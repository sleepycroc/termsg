# Instagram

termsg reads and sends your personal Instagram DMs by reusing a logged-in browser session's cookies.
It never asks for or stores your password: you type it into Instagram's own page in a browser.

## Why this approach

- The official Instagram Messaging API serves only business and creator accounts after Meta review, so it cannot read a personal inbox.
- Logging in to the private mobile API with a password triggers security checkpoints and would mean storing the password.
- termsg instead reuses your session cookies on the API that matches how you connected (see
  [Which API each login uses](#which-api-each-login-uses)).

Nothing here has been verified against live Instagram. Everything below follows the public source of the
open-source bridge [mautrix-meta](https://github.com/mautrix/meta) (commit `3fd0a30`), and termsg's tests run
against local mocks written from that reading; your first real session is the real test.

## Which API each login uses

| Login       | API                                      | Host                        |
| ----------- | ---------------------------------------- | --------------------------- |
| `브라우저`  | the web app's GraphQL (`/api/graphql`)   | `https://www.instagram.com` |
| `직접 입력` | Direct v2 REST (`/api/v1/direct_v2/...`) | `https://i.instagram.com`   |

- A session is a browser login's when a browser user agent was stored with it: one that is not empty, has no line
  break and does not start with `Instagram `. Anything else is a manual-entry session. A `직접 입력` reconnect
  stores no user agent, so an old browser one never carries over.
- Direct v2 REST exists only on the mobile host, which answers a browser user agent with
  `400 {"message":"useragent mismatch"}`; `www.instagram.com/api/v1/direct_v2/inbox/` answers its logged-out
  `404` page. So a browser login's session never calls `/api/v1/direct_v2/`.

### Browser login: web GraphQL

GraphQL needs the request tokens (`DTSGInitData`, else `DTSGInitialData`, and `LSD`), the device id, the web app id,
the actor ids (`CurrentUserInitialData`'s `IG_USER_EIMU` and `USER_ID`, else `ACCOUNT_ID`), the page envelope
(`SiteData` and `WebConnectionClassServerGuess`) and, when the page has it, the viewer (`PolarisViewer`) from the
inbox page's config entries, plus the `__user`, `jazoest` and `__comet_req` query parameters of the `u` URL in
`<script id="__eqmc">`, read by its id. The browser login reads that page in its own browser and stores what it found as `pageConfig` (see
[Log in with a browser](#log-in-with-a-browser)), so a session normally never loads the page itself.

- **Reading the page.** termsg takes every `<script type="application/json">`, decodes it as JSON and walks
  `require` → `ScheduledServerJS` `handle` → `__bbox` (`require` and `define`), reading each define entry
  `[name, deps, value, id]` by position, as mautrix does. The same walk finds each `Bootloader` `handlePayload`
  module for `__csr` (below). A page without the viewer is no logout: the GraphQL inbox
  query decides that. A page without the two tokens is an error that describes the page (see below).
- **Proving the page is the session's.** termsg uses or stores a page's tokens only when `PolarisViewer.id`, when the
  page has it, is `ds_user_id`, and the page names the actor: `IG_USER_EIMU` is set and not `0` (the `av` the web
  client sends, and all that instaloader's live-tested client needs), or that viewer is there. A missing viewer alone
  proves nothing either way. `USER_ID`/`ACCOUNT_ID` and `__eqmc`'s `__user` are not part of the proof: a logged-in
  instagram.com page carries `"USER_ID":"0"` and `__user=0` for an Instagram account, and mautrix reads `USER_ID` 0 as
  logged out only on Messenger. This holds for the browser login's page, a first load, and a reload. An unproven
  login or first load stops with `인스타 연결 정보를 새로 받아야 해요. /연결 인스타 를 다시 해 주세요 [...]` and
  nothing is stored; the brackets say the viewer (`none`, `same` or `other`), whether `IG_USER_EIMU`, `USER_ID` and
  `__user` are `none`, `0` or `set`, and the page's fingerprint, with no id value. An unproven reload keeps the held
  config, like a reload without tokens.
- **Large ids.** Every whole number of the page's JSON above 2^53 is kept as its exact digits, so an unquoted
  17-digit `IG_USER_EIMU` is sent as `av` unchanged instead of rounded.
- **Loading it over HTTP** happens only when no `pageConfig` of version 3 is stored (none, or one a login stored
  before the actor ids or the `__dyn`/`__csr` bitmaps were kept, which then gets this proven fresh load), once before the first GraphQL call, and when GraphQL answers code `1357004`. The request looks like a Chrome navigation: the full navigation `Accept`,
  `Sec-Fetch-Dest: document`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Site: none`, `Sec-Fetch-User: ?1`,
  `Upgrade-Insecure-Requests: 1`, `Accept-Language`, `dpr`, `viewport-width`, `x-asbd-id` and the client hints, with no
  API headers. termsg follows at most 5 redirects itself, only to https on `instagram.com`, and judges each one (see
  below). A reload keeps the viewer fields the new page lacks. After a failed load termsg waits 1 minute before the
  next one, doubling up to 15; it keeps using the config it has meanwhile. A realtime reconnect never loads the page.
- **Cookies.** Every request sends the whole `instagram.com` cookie jar of the browser login (`cookieJar`), and every
  cookie Instagram sets is merged into it and saved; an expired one is dropped. Older logins send the session and
  device cookies instead.
- **Client hints.** `sec-ch-ua`, `sec-ch-ua-mobile` and `sec-ch-ua-platform` come from the login browser's
  `navigator.userAgentData` (`clientHints`), read once on its first HTTPS page, and `sec-ch-prefers-color-scheme`
  from its `prefers-color-scheme` media query; `dpr` falls back to its `devicePixelRatio`, `viewport-width` (the
  `wd` cookie's width) to its `innerWidth`, and `X-IG-Max-Touch-Points` is its `navigator.maxTouchPoints`. A session without stored hints sends no `sec-ch-ua*`
  at all; none is ever made up from the user agent. The full version list and platform version are not sent,
  because the stored data cannot give them.
- **Accept and language.** A page load sends the `accept` and `accept-language` the login browser sent on its own
  inbox navigation, and a GraphQL call the `accept` of that page's first GraphQL `fetch` (`headerValues`, recorded
  passively at login; Chrome's `*/*` when the page sent none). The WebSocket upgrade sends the same
  `accept-language`.
- **Sessions stored before #97** lack those values. They keep working with Chrome's own defaults (the navigation
  `accept` with `image/jxl`, `*/*` for a `fetch`, `en-US,en;q=0.9`, no client hints), log
  `인스타 연결을 새로 하면 브라우저와 같은 헤더를 보내요. /연결 인스타 를 다시 해 주세요` once, and a `1357001` message
  says `headerValues=default` (else `browser`) and `fetchAccept=default` or `browser`, with no value. The next
  browser login records the real values.

Every call is then a form `POST` to `/api/graphql` with the page envelope and the operation, and the headers
`X-CSRFToken`, `X-FB-LSD`, `X-FB-Friendly-Name`, `X-IG-App-ID` (the page's, else `936619743392459`),
`X-ASBD-ID: 359341`, `X-IG-WWW-Claim`, `X-Mid` (the `mid` cookie, when there is one), `X-IG-Max-Touch-Points`,
`Origin`, `Referer` (`/direct/inbox/`), `Sec-Fetch-*` (empty, cors, same-origin) and the browser's `Accept`, with
the browser's user agent, language, client hints and the cookie jar.

| Field                                                       | Value                                                                        |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `av`                                                        | `IG_USER_EIMU`                                                               |
| `__user`                                                    | `__eqmc`'s `__user` as it is, `0` included; never `ds_user_id`               |
| `__a`, `__d`                                                | `1`, `www`                                                                   |
| `__req`                                                     | the page's request count in base 36, the first `2`                           |
| `__s`                                                       | three random 6-character lowercase parts joined by `:`, chosen once per page |
| `__hs`, `__hsi`                                             | `SiteData.haste_session`, `SiteData.hsi`                                     |
| `__dyn`                                                     | the bitmap of the page's define-entry ids (below)                            |
| `__csr`                                                     | the bitmap of the page's Bootloader resource indexes (below)                 |
| `dpr`                                                       | `SiteData.pr`, at most 4 significant digits                                  |
| `__ccg`                                                     | `WebConnectionClassServerGuess.connectionClass`                              |
| `__rev`, `__spin_r`, `__spin_b`, `__spin_t`                 | `SiteData.__spin_r` (twice), `__spin_b`, `__spin_t`                          |
| `__comet_req`, `jazoest`                                    | `__eqmc`'s query parameters                                                  |
| `fb_dtsg`, `lsd`                                            | the tokens                                                                   |
| `fb_api_caller_class`, `fb_api_req_friendly_name`, `doc_id` | `RelayModern`, the operation's name and id                                   |
| `variables`, `server_timestamps`                            | the operation's JSON, `true`                                                 |

A field the page lacks is left out rather than sent empty. `__req` and `__s` belong to the loaded page, so a
reload starts both again. This follows mautrix's web request (`pkg/messagix/httpclient/http.go:361-395`), with `av`
set as instaloader's working client sends it (PR #2795).

`__dyn` and `__csr` are computed once per loaded page, from every JSON script of it, with duplicate indexes collapsed:

- `__dyn` sets the id of every define entry (`id > 0`, at most 2^20).
- `__csr` sets the indexes listed in each Bootloader payload item's `csrUpgrade` and in the `p` of each `rsrcMap`
  entry that counts. With `BootloaderConfig.phdOn` true only an entry whose `c` is 2 counts; with it false, or
  without a `BootloaderConfig`, every entry whose `c` is set and not 0. A list looks like `:12,34,56`; the leading
  colon goes, and every whole number but 0 is an index.
- The bitmap has a 1 at each index and 0 elsewhere (index 0 is always 0). It is written as the first element's value,
  then each run of equal values as the Elias-gamma code of its length (its binary digits after one `0` per digit past
  the first), padded with `0` to a multiple of 6 bits. Each 6-bit group, read most significant bit first, is one
  character of `0-9 a-z A-Z - _`. Two worked examples: indexes 2, 3 and 5 give `0 010 010 1 1` →
  `001001 011000` → `9o`; indexes 1 to 40 give `0 1 00000101000` → `010000 010100 000000` → `gk0`.
- A field with no index is left out. A page-only reader cannot see the defines that scripts load later, so these
  match what mautrix sends for the same page, not necessarily what a browser sends after it has loaded its bundles.
  The browser login therefore records whether its own first GraphQL request from that page sent the same values
  (below).

| What                 | Operation                    |
| -------------------- | ---------------------------- |
| check, list and poll | `PolarisDirectInboxQuery`    |
| open a chat          | `IGDThreadDetailQuery`       |
| older messages       | `IGDMessageListOffMsysQuery` |
| send text            | `IGDirectTextSendMutation`   |

- Each operation has a `doc_id`, a hash of the web app's current bundle. Instagram can retire one with any web
  deploy; the error then names the operation. All four live in `src/services/instagram/web/protocol.ts`.
- A chat's id is the thread's short id, the same id the realtime socket names it by.
- `X-IG-WWW-Claim` starts at `0` and follows the `x-ig-set-www-claim` header of Instagram's answers, in memory only.
- A send may need more than reads do; that is unverified.
- Threads with end-to-end encryption may not appear in these queries at all. They are unsupported and unverified.

| Instagram answers                                                                                                      | termsg shows |
| ---------------------------------------------------------------------------------------------------------------------- | ------------ |
| Each failure says what happened, in the page load and in GraphQL alike. Redirect targets are judged in mautrix's order |
| (challenge, suspended, consent, checkpoint, login).                                                                    |

| Instagram answers                                                                                                                       | termsg shows                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| code `1675004`, or HTTP `429`                                                                                                           | `rate_limited`; polling backs off                                                                    |
| a redirect to `/accounts/login/` or `/login.php`, or HTTP `401`                                                                         | `인스타가 로그인 화면으로 보냈어요 (로그인 만료). /연결 인스타 를 다시 해 주세요`                    |
| a `Set-Cookie` that clears `sessionid`                                                                                                  | `인스타가 세션 쿠키를 지웠어요. /연결 인스타 를 다시 해 주세요`                                      |
| a redirect to `/challenge/`, `/auth_platform/`, `/accounts/scraping_warning/`, `/accounts/update_risky_contactpoint/` or `/checkpoint/` | `인스타가 본인 확인을 원해요. /연결 인스타 를 다시 해 주세요`                                        |
| a redirect to `/accounts/suspended/` or `/accounts/disabled/`                                                                           | `계정이 제한됐어요.`                                                                                 |
| a redirect to `/consent/`, `/terms/unblock/` or `/privacy/consent/...`                                                                  | `인스타가 동의 화면을 띄웠어요. 브라우저로 인스타에 들어가 동의한 뒤 /연결 인스타 를 다시 해 주세요` |
| a redirect to another host (the page load)                                                                                              | `인스타가 다른 주소(<host>)로 보냈어요`; nothing is sent there                                       |
| a page without the two tokens                                                                                                           | `인스타 페이지에서 토큰을 찾지 못했어요 [...]`                                                       |
| code `1357001`                                                                                                                          | `인스타 GraphQL 이 로그인이 필요하다고 했어요. /연결 인스타 를 다시 해 주세요 [...]`                 |
| a page that does not prove the session's actor (a login or first load)                                                                  | `인스타 연결 정보를 새로 받아야 해요. /연결 인스타 를 다시 해 주세요 [...]`                          |
| code `1357004` (reload the page)                                                                                                        | termsg loads the page again and retries once; a second `1357004` is unavailable                      |
| code `1357004` and the reload finds no tokens, or must wait                                                                             | `인스타 페이지 토큰을 새로 받지 못했어요. 잠시 후 다시 시도해요 (계속되면 /연결 인스타) [...]`       |
| a GraphQL redirect no rule names                                                                                                        | `인스타 GraphQL 이 <path>로 보냈어요`                                                                |
| a GraphQL answer that is not JSON (an HTML page)                                                                                        | `인스타 GraphQL 이 JSON 대신 <content-type> 을 줬어요 [HTTP <status>; <size> B; title "..."]`        |
| code `1357031`                                                                                                                          | `인스타가 이 내용을 보여 주지 않았어요`                                                              |
| any other error without usable data                                                                                                     | `Instagram <operation>: <message>`                                                                   |
| HTTP `5xx`                                                                                                                              | a network error                                                                                      |

`[...]` is the page's fingerprint: where the page came from (the login browser's received document, its DOM, or an
HTTP load), the HTTP status, the final path, its size, how many JSON and `data-sjs` scripts it had, which config
entries it held, whether the request was a navigation, the first 60 characters of its title, and for a reload the age
of the stored config. It never holds a cookie, token or id value, and it appears only in these failure messages: a
successful connect prints nothing about the page. For code `1357001`, `[...]` instead lists Instagram's
`errorSummary`, `errorDescription`, `fbtrace_id` and the path of `redirectTo`, then whether `av` was sent, whether it
equals `USER_ID`, whether `__user` is the Instagram id (`ds_user_id`), whether it came from `__eqmc`, and the config
version (`envelope v3`), then `dynEqual` and `csrEqual`: whether the login browser's own first GraphQL request from
the stored page sent the same `__dyn` and `__csr` (`yes` or `no`, never the values; `unseen` when the login saw no
such request or the page was loaded since); other errors add the trace id and redirect path. Every sent cookie, token and actor id in
them is shown as `[redacted]`. Partial errors beside usable data are ignored, and concurrent reloads share one request.

### Manual entry: Direct v2 REST

The mobile profile: the Android app's user agent, `X-IG-App-ID: 567067343352427`, `X-IG-Capabilities`,
`X-IG-Connection-Type` and `X-CSRFToken`, with the session cookies. It lives in `src/services/instagram/profile.ts`.
A send posts `/api/v1/direct_v2/threads/broadcast/text/` with the install's `_uuid`.

When Instagram refuses a request, termsg shows its reason: the answer's `message`, `error_type`, `error_title` or
`feedback_message`, else `HTTP <status>` and the first 200 characters of the answer, with every cookie and token value
that was sent replaced by `[redacted]`. `useragent mismatch` shows
`인스타가 요청 형식을 거절했어요 (useragent mismatch). /연결 인스타 를 다시 해 주세요`.

## Chrome network module

Bun's own `fetch` and WebSocket send a TLS hello that no browser sends (HTTP/1.1 only, no GREASE, a fixed
extension order). Issue #88 moves a browser login's web traffic onto
[curl-impersonate](https://github.com/lexiforest/curl-impersonate) (MIT), which speaks TLS and HTTP/2 the way
Chrome does. A browser login's session sends its page loads, its GraphQL calls and its realtime socket through it,
and the login's own inbox check goes through it too; a manual-entry session keeps Bun `fetch` and Bun's WebSocket.
The first browser login downloads and verifies the module (below).

The module is libcurl-impersonate v2.4.2, used as a shared library. Only two platforms are supported, the two
whose release tarball and library are both pinned in `src/services/instagram/chrome/pins.ts`:

| Platform           | Tarball SHA-256 | Library SHA-256                                     |
| ------------------ | --------------- | --------------------------------------------------- |
| `arm64-macos`      | `5332abcf…f05a` | `53e925db…7527` (`libcurl-impersonate.4.8.0.dylib`) |
| `x86_64-linux-gnu` | `41ef1eab…8dba` | `17ee6420…f6c8` (`libcurl-impersonate.so.4.8.0`)    |

Every other platform, including musl Linux (found through `/lib/ld-musl-*.so.1`, else `ldd --version`) and
Windows, gets `이 기기에서는 인스타 크롬 네트워크를 쓸 수 없어요 (<platform>)`.

Installing checks the tarball against its pin before extracting anything, extracts only the library and its
`LICENSE*` files (curl, BoringSSL, nghttp2/3, ngtcp2, brotli, zstd, zlib, c-ares; on Linux also libidn2's
LGPL/GPL notices), checks the library against its own pin and writes it atomically to
`<config>/lib/v2.4.2/libcurl-impersonate.dylib` (`.so` on Linux), next to the LICENSE files. `<config>` is
`$XDG_CONFIG_HOME/termsg`, else `~/.config/termsg`. The file is hashed again every time it is loaded; a changed
file gives `인스타 네트워크 모듈 파일이 고정된 해시와 달라요 (<path>)` and is never replaced on its own, and
nothing is ever updated automatically. A failed download gives `인스타 네트워크 모듈을 받지 못했어요: <reason>`.

To use a library you have instead of the download, name it in `config.json`:

```json
{ "curlImpersonateLibrary": "/absolute/path/to/libcurl-impersonate.4.8.0.dylib" }
```

The file must match the library pin of your platform; it is then copied into the same directory and loaded from
there. A value that is not an absolute path stops termsg with a config error, and saving the config keeps the key.

`bun scripts/pin-curl-impersonate.ts` regenerates the pins for a new release: it checks each tarball against the
`digest` the GitHub API publishes for the asset and hashes the library inside it.
`bun scripts/install-curl-impersonate.ts [--probe]` installs and verifies the library into `$XDG_CONFIG_HOME/termsg`
and, with `--probe`, loads it through the FFI shim and prints its version; CI runs it before `bun run check` and
points the real-library tests at it with `TERMSG_TEST_CURL_CONFIG`. Without that variable those tests skip with a
stated reason, and with `CI=true` a missing library fails them.

### The helper

The library runs in a helper process (`src/services/instagram/chrome/helper-main.ts`), one per termsg process,
started with the same Bun on the first web request or by a login's preflight. Its stderr goes to `termsg.log`,
never the terminal. termsg and the helper exchange length-prefixed frames over stdin and stdout
(`u32 length | u8 type | u32 id | payload`; heads as JSON, bodies as raw bytes). The helper drives one curl multi
handle (perform, read finished transfers, poll 5 ms while transfers run, otherwise wait for the next frame), with
HTTP/2 multiplexing and `PIPEWAIT`, so a page load and the GraphQL calls share one connection. curl's own cookie
engine stays off; the session's jar is the only one. libcurl's variadic `setopt`/`getinfo` calls go through a
small C shim built at run time by `bun:ffi`'s `cc` (TinyCC inside Bun), bound with `dlsym` to the pinned library
so no other libcurl in the process can answer for it.

- A request body is at most 1 MiB; a response streams with 1 MiB of unread credit, after which its transfer
  pauses until termsg reads on. The body arrives decoded (gzip, deflate, br, zstd), without `content-encoding`
  and `content-length`, and every `Set-Cookie` line is kept.
- Redirects are never followed by the helper: callers send `redirect: "manual"`, and `redirect: "follow"` is
  refused as a programming error.
- termsg pings the helper every 10 s. Three missed answers kill it, and any exit termsg did not ask for fails
  every pending request with `인스타 네트워크 도우미가 멈췄어요. 다시 시도해 주세요` (`network`); nothing is sent
  again. A new helper starts after 1 s, doubling up to 30 s. Quitting asks the helper to stop, closes its stdin,
  and kills that PID only after 2 s. The helper also exits when its stdin closes, so it never outlives termsg.
- A start failure (the library does not load, the shim does not compile) is
  `인스타 네트워크 도우미를 시작하지 못했어요: <reason>`.

### Target and headers

The curl-impersonate target follows the browser that logged in: the newest target at or below its Chrome major,
the `_macos` variant for a macOS UA when that major has one (Chrome 159 on macOS or Linux uses `chrome154`). The
UA, `sec-ch-ua` and the client hints always carry the browser's real values. A Windows UA gives
`윈도우의 인스타 연결은 아직 지원하지 않아요`; a Chrome major below `chrome142`, or more than 8 above the chosen
target, gives `브라우저 크롬 <n> 버전에 맞는 네트워크 프로필이 없어요. termsg를 업데이트해 주세요`.

Each request kind has one ordered list of header names, keyed by `sec-fetch-mode`: `navigate` for a page,
`cors` for GraphQL. The helper sends exactly that order (`CURLOPT_HTTPHEADER_ORDER`), with `priority`
(`u=0, i` for a page, `u=1, i` for GraphQL), `accept-encoding: gzip, deflate, br, zstd` and the cookie as one
field per crumb, as Chrome sends it over HTTP/2. A header a template does not name is an error, never appended.
A page load no longer sends `x-asbd-id`, which a browser can only add to the page's own `fetch` calls.

### The WebSocket

The realtime socket goes through the same helper. Its upgrade is a curl transfer of its own with
`CONNECT_ONLY=2`, over HTTP/1.1 and without the ALPS extension, as Chrome opens a WebSocket on a fresh connection.
The upgrade's headers follow Chrome 159's order and casing (`Host`, `Connection`, `Pragma`, `Cache-Control`,
`User-Agent`, `Upgrade`, `Origin`, `Sec-WebSocket-Version`, `Accept-Encoding`, `Accept-Language`, `Cookie`,
`Sec-WebSocket-Key`, `Sec-WebSocket-Extensions`; no `Sec-Fetch-*`), and its TLS hello (JA4, JA3N, no ALPS) equals
Aside's in the fingerprint proof below. Like Chrome it offers permessage-deflate (`CURLWS_PERMESSAGE_DEFLATE`):
curl writes the extension header and inflates and deflates the messages itself, and a server that declines it
gets plain frames.

Once the upgrade answers `101`, the socket's curl handle stays in the helper's multi handle until the socket
closes: a handle taken out of it no longer reads or writes (libcurl answers `43` and `1`). While a socket is open
the helper keeps polling every 5 ms. Each turn it reads every frame curl holds, joins a message's fragments, passes
binary messages on and drops text ones, and retries whatever part of a send did not go out yet. A close code
travels both ways, so Instagram's `4003` still ends the session as described under
[Real-time messages](#real-time-messages). An answer other than `101` closes the socket with `1006` and
`upgrade HTTP <status>`. A helper that stops ends every open socket as a dropped connection, and the usual
reconnect takes over.

The templates come from the fingerprint proof: names and order, from 20 headless runs of Aside
2.0.2651.161 (Chrome 159.0.8154.109) on fresh temporary profiles with every host mapped to 127.0.0.1, each launch
inside a `sandbox-exec` profile that keeps Aside's updater asleep and the network on localhost, committed in
`src/services/instagram/chrome/expected-client.json`. The same runs compared TLS and HTTP/2 against termsg's
helper: JA4, JA3N, Akamai's HTTP/2 string, ALPS and each request kind's HEADERS weight (set per kind with
`CURLOPT_STREAM_WEIGHT`) are equal; the one difference (Chrome chains a request to a still-open stream, which
libcurl can no longer express) is in [known differences](instagram-fingerprint/known-differences.md); the
WebSocket upgrade matches in full. Since #97 the proof also compares the non-secret header values per request kind
(`accept`, `accept-language`, the client hints, `sec-fetch-*`, `user-agent` and the like): termsg is driven by
what the login's own capture code read in the same headless Aside, and every value equals Aside's. The one
value that differs in a real login, the browser's own navigation `viewport-width` under the desktop layout, is
explained there. CI replays termsg's page load, GraphQL request and
WebSocket upgrade against a local front that closes any non-Chrome ClientHello and compares them with that record. Only HTTP/2 is
used: no HTTP/3 or QUIC, which matches a Chrome whose QUIC is unavailable.

### The switch

`webFetch` in the Instagram options decides how a browser login's session talks to Instagram: the helper (the
default) or Bun `fetch` and Bun's WebSocket. A manual-entry session always uses Bun. With the helper on, a browser login first
runs a preflight right after the browser starts and before the login page opens: the browser's Chrome major must
have a target, the library must be installed and verified, and the helper must start. The inbox check of the
login then sends a page load's headers with the live browser's cookies, UA and hints. A GraphQL failure's
diagnostics name `transport=curl/<target>` (or `transport=bun` with the switch off) and `uaMajor=<n>`. There is
no fallback: when the helper cannot run, the browser login stops with its error instead of using Bun.

## Risk

This is unofficial. Instagram may ask you to log in again, show a security challenge, or restrict the account.
termsg receives new messages over Instagram's web realtime socket (see [Real-time messages](#real-time-messages)) and
polls only while that socket is down: slowly (inbox every 30 s plus jitter, doubling the delay after a `429`). A
manual-entry session also reads the open chat every 10 s. A browser login's session reads only the inbox; when the
open chat's last activity moved it reads that chat in full, and any other chat shows at most the inbox's five newest
messages per poll, the rest when you open it. termsg never resends a message by itself; a browser login's send
refused with `1357004` is sent once more with the same offline threading id, as mautrix does.

## Real-time messages

While a chat list or chat is open, termsg keeps one connection to the socket that Instagram's own web inbox uses
(`wss://gateway.instagram.com/ws/lightspeed`). This follows what the Instagram side of the open-source bridge
[mautrix-meta](https://github.com/mautrix/meta) (`pkg/instameow`) does; the protocol is undocumented by Meta.

1. termsg takes the app id, the device id, your account's Meta-side id and the two request tokens from the inbox page
   config it holds (see [Browser login: web GraphQL](#browser-login-web-graphql)); a reconnect uses the same config and
   never loads the page. When the page named no viewer, the Meta-side id comes from the first inbox thread's
   `viewer`; when that is missing too, termsg only polls.
2. It asks Instagram's web API (`/api/graphql`, the inbox query the web app uses) for your mailbox's current
   sequence id.
3. It opens the socket with the same cookies and subscribes to your mailbox from that sequence id.
4. Instagram pushes changes as protobuf messages; every new message in them is matched to a chat by the thread's
   short id (`thread_v2_id` over REST, the chat id itself over GraphQL) and to a sender by
   `interop_messaging_user_fbid`, then shown at once. Your own id comes from a thread's `viewer`, else from the
   page's `IG_USER_EIMU`. A message in a chat termsg
   has not loaded yet makes termsg read the inbox once to find that chat. termsg remembers the newest sequence id it
   saw and resubscribes from there after a reconnect, so nothing pushed in between is lost; when Instagram says that
   id is too old, termsg asks for a fresh one.
5. termsg pings the socket every 10 s and treats 30 s without an answer as a dropped connection.

When the connection drops, termsg reconnects after 1 s, then after 2 s. After three failures in a row it falls back to
polling as above and tries the socket again every 5 minutes; once the socket works again, polling stops.
A message seen both ways (by polling first or by the socket first) is shown once.

When Instagram ends the session (a deauth frame, close code `4003`, or the inbox page sending termsg to the login),
termsg stops receiving and shows `인스타가 다시 로그인하래요. /연결 인스타 를 다시 해 주세요`.
Reconnect with `/연결 인스타`. An upgrade refused with `401` counts as a drop (the helper names it
`upgrade HTTP 401`; Bun's WebSocket gives no status); after three, termsg polls, and the GraphQL inbox query then
shows whether the session ended.

The socket gets the same cookie jar and the user agent stored with it. After `직접 입력`, that user agent is the mobile
app's, which the web inbox may refuse; then termsg simply keeps polling.

termsg's tests run against a local fake of this socket written from the bridge's source. They prove that termsg
follows that reading of the protocol, not that Instagram behaves the same; your first real session is the real test.

## Log in with a browser

`/연결 인스타` (or `termsg connect instagram`) asks `로그인 방법`; `브라우저`, the default on Enter, does the rest:

1. termsg starts a Chromium-family browser with a fresh temporary profile and opens Instagram's login page
   (`https://www.instagram.com/accounts/login/`) in it through the browser's DevTools protocol. Your own browser
   profile, its cookies and its open windows are never touched.
   Before the page loads, termsg adds a small script that clicks Instagram's "decline optional cookies" button
   when the cookie banner appears, and lays the page out at desktop width (1280 px) when the window is narrower,
   so Instagram does not switch to its mobile layout.
2. Log in there, including two-factor or a security check if Instagram asks for one.
3. The login counts as done only when the page itself has reached a logged-in page of Instagram (the home page,
   `/direct/inbox/`, `/direct/t/<id>/` or `/accounts/onetap/`, read from the page's own navigations) **and**
   `sessionid`, `csrftoken` and `ds_user_id` are all set for `instagram.com`. The cookies alone do not end it.
4. termsg then opens `https://www.instagram.com/direct/inbox/` once with those cookies and the browser's own
   user agent, client hints and the `accept` and `accept-language` of the window's current page, while the window
   is still open:
   - the inbox page: termsg reads that page in the login window itself. It opens `/direct/inbox/` there (unless it is already there),
     waits for the page's load event, and reads the document the browser received (else the page's JSON scripts).
     It keeps the page's request tokens and ids (`pageConfig`), every `instagram.com` cookie of the browser at that
     moment (`cookieJar`), the browser's `navigator.userAgentData` with its touch points, pixel ratio and color
     scheme (`clientHints`, read once on the first tick the window shows an HTTPS page of the login's site, before
     the inbox check, and again on later ticks until it can be read; a login that never reads it stops with
     `브라우저에서 크롬 정보를 읽지 못했어요. /연결 인스타 를 다시 해 주세요`), and the `accept` and `accept-language`
     the inbox navigation and its first GraphQL `fetch` sent (`headerValues`). From the login page on, termsg
     only listens to the window's network requests (`Network.requestWillBeSent` and
     `Network.requestWillBeSentExtraInfo`, keeping only `accept`, `accept-language` and
     `sec-ch-prefers-color-scheme`; no cookie or token is copied, stored or logged): if the inbox document it reads
     sent a GraphQL `POST` of its own, `pageConfig` also records whether that request's `__dyn` and `__csr`
     equal the ones termsg computes from the same page, as two yes/no flags. Where the window lands decides
     the rest: a challenge or checkpoint is handled as below, `/accounts/onetap/` opens the inbox once more, a second
     one stops with `인스타가 로그인 확인 화면에서 넘어가지 않았어요`, the login page, a suspended account, a consent
     screen or another host stop with the texts above, a page without the two tokens stops with
     `인스타 페이지에서 토큰을 찾지 못했어요 [...]`, a page that does not prove the session's actor (see
     [Browser login: web GraphQL](#browser-login-web-graphql)) stops with
     `인스타 연결 정보를 새로 받아야 해요. /연결 인스타 를 다시 해 주세요 [...]` and stores nothing, and a page that has not loaded after 30 checks (about 30 seconds) stops with
     `인스타 받은편지함 페이지가 열리지 않았어요 [...]`. A page without the viewer does not stop the login;
   - a redirect to a challenge or checkpoint: termsg shows `인스타가 본인 확인을 원해요. 창을 다시 열게요`, sends
     the open window to that page and keeps waiting. Pass the check there; once Instagram leads back to a
     logged-in page, termsg checks the inbox one more time;
   - a suspended account: the login stops with `계정이 제한됐어요.`;
   - HTTP `429`: the login stops with `잠시 후 다시 해 주세요.`.
5. termsg closes the window, deletes the temporary profile, and continues exactly as with typed cookies
   (the account check and the risk notice).

The browser login keeps `pageConfig` and `cookieJar` as hidden secrets (JSON, in the credential store like the other
secrets; a realistic jar is well under 2 KB), and the browser's user agent, `clientHints` and `headerValues` as
hidden fields in `config.json`. It also keeps, as before, the optional cookies `mid`, `ig_did`, `datr`, `shbid`, `shbts` and `rur` as
`deviceCookies`, which older logins rely on. Every Instagram request then uses that user agent and web GraphQL, and
sends the whole jar. When Instagram sets a cookie, termsg merges it into the jar and saves the jar (and `csrftoken`
as its own secret); saves happen one at a time and always end with the latest state. The next browser login sets
`mid`, `ig_did` and `datr` (from the jar, else from `deviceCookies`) in the fresh profile before the login page opens,
so Instagram sees a device it knows instead of a new one each time. `직접 입력` stores none of them and keeps the
mobile app's user agent and Direct v2 REST.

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

termsg checks the cookies by loading the first page of your inbox and shows your username as the account; after
`브라우저` it uses the stored page config and loads no page first.
After `브라우저` that is the page's `PolarisViewer` username, else a thread's viewer, else `ds_user_id`; an empty
inbox still passes.
A stable random device id (`_uuid`) is created once and kept in termsg's Instagram state directory.

## What termsg shows

- Chats: the newest inbox threads, titled by the thread name or the other people's names. Manual entry lists up to
  100; a browser login lists the inbox's first page only. Unread is shown as 1 for a thread Instagram marks unread,
  and after a browser login also when your read mark is older than the thread's last activity.
- Messages: text as written; other items as labels such as `[사진]`, `[동영상]`, `[링크] ...`, `[게시물]`, `[릴스]`,
  `[스토리]`, `[음성 메시지]`, `[GIF]`, `[스티커]`, `[좋아요]`, and `[지원하지 않는 메시지]` for anything
  unknown. A browser login pages history 20 messages at a time.
- Search: matches the titles and recent message text of chats termsg has already loaded; there is no server search.
- Send: text only. Over REST a send counts as sent only when Instagram answers `status=ok` with a `payload.item_id`;
  over GraphQL, only with the sent message's id.

## Owner live-test checklist

Run these once with your own account and report anything that fails, with the error text termsg shows.

1. Connect with `브라우저` (or with the three cookies). Expect your Instagram username as the account.
   With `브라우저`, also report which browser opened, whether the cookie banner was declined by itself, whether the
   page used the desktop layout, and whether the window closed by itself after the login.
   Connect with `브라우저` a second time and report whether Instagram treated it as a known device (no new-login
   mail or prompt).
   - A `브라우저` login talks to `www.instagram.com/api/graphql`; `직접 입력` talks to `i.instagram.com`.
     Report which login you used with any error. An error naming an operation such as
     `IGDThreadDetailQuery` may mean its `doc_id` was retired.
   - `인스타 GraphQL 이 로그인이 필요하다고 했어요 [...]`: report the whole line; its flags say which actor ids were sent.
   - `login_required`: Instagram rejected the cookies on that profile. Report it.
   - `checkpoint_required` or `challenge_required`: Instagram wants a security check. Open Instagram in the browser, pass the check, copy fresh cookies, reconnect, and report that it happened.
   - HTTP `400` or `403`: report the status and the reason or body text shown after it (secrets are already
     `[redacted]`).
2. Open Instagram in termsg. Expect your recent DM threads with the right names, newest first. Report missing or misnamed threads.
3. Open a long thread and page back. Expect older messages in order, photos and videos as `[사진]` / `[동영상]`.
   Report any item shown as `[지원하지 않는 메시지]` and what it really was.
4. Send a short text to a test account or a friend who expects it. Expect it to appear once in the Instagram app.
   After a `브라우저` login this is the first real test of `IGDirectTextSendMutation`; report any refusal text.
   If termsg reports the send as uncertain, report that and check the app before sending again.
5. Have someone message you while the chat is open. Expect it within a second or two, in that chat and in any other.
   If it takes about 10 seconds (or about 40 in another chat), the realtime socket is not working and termsg is
   polling: report it, with any error line termsg showed.
   Also report whether `인스타가 다시 로그인하래요` ever appears while the session still works in the browser.
   Any error that ends in `[...]` carries the page's fingerprint: report it as shown, it holds no secret.
6. Leave termsg running for an hour. Report any `rate_limited` errors, a `checkpoint_required` / `login_required` that appears later, or warnings from Instagram in the app.
