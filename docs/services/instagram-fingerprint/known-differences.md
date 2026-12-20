# Known differences: Aside 159 vs termsg's `chrome154`

Recorded on 2026-12-20 (UTC) with `bun scripts/fingerprint/record.ts <out> 20` on macOS arm64: 20 runs of headless
Aside 2.0.2651.161 (Chrome/159.0.8154.109) and 20 runs of termsg's web client with the Chrome switch on (the
helper, libcurl-impersonate v2.4.2, target `chrome154`). Both ran against the local fingerprint front on
127.0.0.1 (`src/services/instagram/chrome/proof/`). Header names and their order were kept, and since #97 the
values of the non-secret headers only (`VALUE_NAMES` in `front.ts`: `accept`, `accept-encoding`, `accept-language`,
`sec-ch-ua*`, `sec-ch-prefers-color-scheme`, `sec-fetch-*`, `priority`, `upgrade-insecure-requests`, `user-agent`,
`dpr`, `viewport-width`); no cookie, token or form value was stored. This record (2026-12-21 01:45:41–01:45:58 KST,
#97) ran every Aside launch contained (see [Containment](#containment)), and the read-only guard showed none of the
owner's watched files changed in any run. Aside's TLS, HTTP/2 and header-name summary equals the previous contained
records' except that one of 20 GraphQL requests chained (`1:7:219`, see 1 below). Earlier recordings were not
contained; see [Disclosure](#disclosure).

The human-readable capture is [aside-159.json](aside-159.json). CI compares termsg against the committed
[expected-client.json](../../../src/services/instagram/chrome/expected-client.json), never against Aside.

## Does `chrome154` equal the current Aside major?

| component                                   | Aside 159                                                                                | termsg `chrome154`                     | equal?                                                       |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| JA4, fresh connection                       | `t13d1517h2_8daaf6152771_cb7bf5808d99`                                                   | `t13d1517h2_8daaf6152771_cb7bf5808d99` | yes                                                          |
| JA4, resumed connection (PSK)               | `t13d1518h2_8daaf6152771_e2d80978ab2e`                                                   | `t13d1518h2_8daaf6152771_e2d80978ab2e` | yes                                                          |
| JA3N, fresh / resumed                       | `bd4930bd9b000ee684830e44bab76fdf` / `fc2a28e7510947164c2a939bf8fd762d`                  | same                                   | yes                                                          |
| Akamai H2                                   | `1:65536;2:0;4:6291456;6:262144\|15663105\|0\|m,a,s,p`                                   | same                                   | yes                                                          |
| ALPS codepoint                              | `44cd` (new)                                                                             | `44cd`                                 | yes                                                          |
| HEADERS priority, page load                 | `1:0:255` (20 of 20 runs)                                                                | `1:0:255`                              | yes                                                          |
| HEADERS priority, GraphQL `fetch`           | `1:0:219` (19 of 20 runs here, `1:7:219` in 1; earlier records saw `1:3:219` in 1 of 20) | `1:0:219`                              | yes on stream 0; see 1 below                                 |
| HEADERS priority, `fetch` after a reconnect | `1:0:219` (20 of 20 runs here; an earlier record saw `1:1:219`)                          | `1:0:219`                              | yes on stream 0; chaining can also happen there, see 1 below |
| WebSocket JA4 (fresh, ALPN `http/1.1`)      | `t13d1517h1_8daaf6152771_c4a234726a38`                                                   | `t13d1517h1_8daaf6152771_c4a234726a38` | yes                                                          |
| WebSocket JA3N / ALPS                       | `7ba7e6930b132dd5369fb20afdd372da` / none                                                | same                                   | yes                                                          |
| WebSocket upgrade header order              | 13 names (`Host` … `Sec-WebSocket-Key`, `Sec-WebSocket-Extensions`)                      | the same 13, same order and casing     | yes                                                          |

The WebSocket has no difference left. Since #88 PR-C it goes through the helper (`CONNECT_ONLY=2`, HTTP/1.1,
`SSL_ENABLE_ALPS=0`, `CURLOPT_HTTPHEADER_ORDER`, `CURLOPT_WS_OPTIONS` = `CURLWS_PERMESSAGE_DEFLATE`): its hello
equals Aside's, and its upgrade sends Aside's 13 names in Aside's order and casing, curl writing
`Sec-WebSocket-Extensions` last as Chrome does. curl inflates and deflates the messages itself. Its
`User-Agent`, `Accept-Encoding` and `Accept-Language` values equal Aside's (see [Header values](#header-values)).

Also equal: the extension order is shuffled on every connection by both (20 distinct orders in 20 runs each),
the cookie goes out as one field per crumb, a document load and a GraphQL request share one h2 connection, a
zstd body decodes, a connection after a dropped one offers a pre-shared key, and the header names of a page load
and of a GraphQL request come in the same order.

## Header values

Since #97 the proof compares values per request kind (`valueDifferences` in `record.ts`; CI compares termsg's runs
with Aside's values committed in `expected-client.json`, and `record.ts` fails on any difference outside
`KNOWN_VALUE_DIFFERENCES`). termsg is never given hand-written values: in each run the login's own capture code
reads them in the same headless Aside on the proof page (#97 R5), `liveUserAgent` and `readClientHints` (R3, with
`innerWidth`, from which termsg's `viewport-width` falls back when there is no `wd` cookie) on the start page and `browserHeaderValues` (R2) on the compared navigation and its first `fetch`, and termsg's run
that follows sends them. The 20 captures were identical, and the media query's color scheme equalled the
navigation's `sec-ch-prefers-color-scheme` in every run (R7).

| kind                          | header                                                                                  | Aside 159                                                                                                                                           | termsg | equal? |
| ----------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------ |
| page load                     | `accept`                                                                                | `text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7` | same   | yes    |
| page load, `fetch`, WebSocket | `accept-language`                                                                       | `ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7`                                                                                                               | same   | yes    |
| page load, `fetch`            | `sec-ch-ua` / `-mobile` / `-platform`                                                   | `"Chromium";v="159", "Not/A)Brand";v="8"` / `?0` / `"macOS"`                                                                                        | same   | yes    |
| page load, `fetch`            | `sec-ch-prefers-color-scheme`, `dpr`                                                    | `light`, `1`                                                                                                                                        | same   | yes    |
| page load                     | `sec-fetch-site` / `-mode` / `-user` / `-dest`, `upgrade-insecure-requests`, `priority` | `none` / `navigate` / `?1` / `document`, `1`, `u=0, i`                                                                                              | same   | yes    |
| `fetch`                       | `accept`, `sec-fetch-site` / `-mode` / `-dest`, `priority`                              | `*/*`, `same-origin` / `cors` / `empty`, `u=1, i`                                                                                                   | same   | yes    |
| all                           | `user-agent`, `accept-encoding`                                                         | the browser's UA, `gzip, deflate, br, zstd`                                                                                                         | same   | yes    |
| page load, `fetch`            | `viewport-width`                                                                        | the headless window's width (`748` here)                                                                                                            | same   | yes    |

The compared navigation is Aside's CDP `Page.navigate` to the page after the start page, which is browser-initiated
(R4): `sec-fetch-site: none`, `sec-fetch-user: ?1` and no `referer`, the pattern termsg's document loads model (a
typed navigation). The start page answers `Accept-CH: dpr, viewport-width, sec-ch-prefers-color-scheme`; the #97
R2 probe showed Aside sends those three on the next navigation, and none on a first navigation without it, so
`Critical-CH` is not needed. The probe also showed that Chrome reports a navigation's `accept` and
`accept-language`, and a `fetch`'s `accept-language`, in `Network.requestWillBeSentExtraInfo` only (sometimes
before `Network.requestWillBeSent`), which is why the R2 listener joins both events by `requestId`.

## Differences

1. **HEADERS dependency while another stream is open.** The weight matches: `chrome154` alone sends weight byte
   255 on every stream, so the helper sets `CURLOPT_STREAM_WEIGHT` per request kind from the recorded runs (page
   load 256, `fetch` 220: the byte plus one) and `CURLOPT_STREAM_EXCLUSIVE` to 1. What is left is Chrome's
   chaining: a request issued while an earlier stream of the same or higher priority is still open depends on that
   stream, exclusively (`1:7:219` in 1 of 20 GraphQL runs of this record and `1:3:219` in 1 of 20 of earlier ones, when
   another of the page's requests was in flight).
   termsg always sends dependency 0. The libcurl 8.23 in curl-impersonate v2.4.2 marks `CURLOPT_STREAM_DEPENDS`
   and `CURLOPT_STREAM_DEPENDS_E` deprecated since 8.21.0 with "Has no function" (`include/curl/curl.h` of the
   release), so no option can make a stream depend on another one. When no such stream is open, as for each of
   termsg's requests here, the HEADERS priority equals Chrome's. Akamai's string does not carry it (its priority
   field lists PRIORITY frames, `0` for both).
2. **HTTP/3.** termsg speaks h2 only (D12), as a Chrome whose QUIC is unavailable does.
3. **`viewport-width` of the login browser's own navigation, under the desktop layout.** The login asks for a
   1280-wide layout (`requestDesktopLayout`, `Emulation.setDeviceMetricsOverride`) when the window is narrower,
   as a headless one is. Under that override, headless Aside's navigations still report the real window's width
   (748 in the PTY runs), while its page reports `innerWidth` 1280 and its own `fetch` calls send
   `viewport-width: 1280`. termsg sends the `wd` cookie's width, else the stored `innerWidth`: 1280 on every
   request, equal to the browser's `fetch` and not to its navigation. The proof does not show this, because its
   `asideRun` never sets that override: there `innerWidth`, the navigation and the `fetch` all report the same
   width, and the values are equal.

## Containment

A headless Aside wakes its updater: the browser looks up the updater's Mach services
(`at.studio.AsideUpdater.update`, `at.studio.AsideUpdater.update-internal.<version>`), launchd starts
`AsideUpdater --server` outside the browser, and that process ignores `--host-resolver-rules` and
`--disable-background-networking`: it sends Omaha update checks to `browser-omaha.aside.com` and writes
`updater.log`, `updater_history.jsonl` and `prefs.json` under `~/Library/Application Support/Aside/AsideUpdater`.
Refused the lookup, the browser starts the updater itself through `AsideUpdater.app/Contents/Helpers/launcher`.

So every launch goes through `scripts/fingerprint/launch.ts`: `sandbox-exec` with `(allow default)`, `deny
mach-lookup` for `^at.studio.AsideUpdater`, `^at.studio.AsideKeystone` and
`^at.studio.AsideBrowser.UpdaterPrivilegedHelper`, `deny process-exec` and `deny file-write*` under
`~/Library/Application Support/Aside`, and `deny network-outbound` except `localhost`. Chrome's own helper sandbox
cannot start inside it (`forbidden-sandbox-reinit`), so Aside runs with `--no-sandbox`; nothing on the wire
changes. In this record the unified log shows, per run, the updater lookup denied 3 times, the `launcher` exec
denied 3 times and one helper connection to a non-loopback `:443` denied. Around each run, `guarded()` compares
the size and mtime of the owner's `updater_history.jsonl`, `updater.log`, `prefs.json` and every entry under
`Aside/Crashpad` (stat only) and fails the recording on any change; all 20 runs passed it.

## Disclosure

The earlier recordings were not contained. My headless launches on 2026-12-20 between 23:38 and 23:59:50 KST
(probes, the first two 20-run records and the 20-run record at 23:59:33–23:59:50), and the reviewer's launches at
23:58–00:04, woke the owner's updater. It contacted `https://browser-omaha.aside.com` (Omaha requests logged at
23:39, 23:41–23:43, 23:50, 23:58–23:59, 00:03 and 00:04) and wrote to the owner's AsideUpdater directory. The first
launches (23:38–23:40) also used the owner's `Aside/Crashpad` database before its location moved into the
temporary profile. One contained attempt at 00:09:31 KST, before the exec rule existed, started the updater as a
sandboxed child; the sandbox denied all its writes to the owner's directory and it logged no network attempt.
Nothing contacted Instagram or any Meta host.

## Limits of this record

- Header names, order and values come from headless Aside, which names itself `HeadlessChrome` in its UA. The
  proof drives termsg with that same UA, so the values are compared as sent; on instagram.com the login browser is
  the owner's own Aside, whose UA termsg sends.
- The GraphQL order is Chrome's for a page `fetch` that sets termsg's ten request headers. Instagram's own web app
  was never loaded, so its exact header set is not compared.
- Aside loads `fp.termsg.test` and termsg loads `localhost`, both through 127.0.0.1. Both send an SNI, and the SNI's
  length enters neither JA4 nor JA3.
- The record was made on macOS arm64; CI replays termsg on Linux x86_64 against the same expected record.

## Recording again

After an Aside or library update, install the library (`XDG_CONFIG_HOME=<tmp> bun scripts/install-curl-impersonate.ts`),
set `TERMSG_TEST_CURL_CONFIG=<tmp>/termsg`, then run `bun scripts/fingerprint/record.ts <out dir> 20`. It writes
`aside-<major>.json`, `expected-client.json` and `comparison.md`. Review the diff, copy the first two here and to
`src/services/instagram/chrome/`, and update this page. Aside always runs headless on a fresh temporary profile
with every host mapped to 127.0.0.1, inside the sandbox above, its crash database inside that profile, and only its
own processes are ended; a run that changes any of the owner's watched files fails the recording.
