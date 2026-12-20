import type { StoredPage } from "../realtime/page-config.ts";

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** `__s`: three random 6-character lowercase parts joined by `:` (mautrix `methods/methods.go:37-45`). */
export function webSessionId(): string {
  const part = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) =>
      ALPHABET.charAt(byte % 36),
    ).join("");
  return [part(), part(), part()].join(":");
}

export type Envelope = Readonly<Record<string, string>>;

/**
 * The page fields every GraphQL form starts with: `av` is the page's `IG_USER_EIMU` and `__user`
 * its `__eqmc` user, never `ds_user_id`; the `SiteData`, `__eqmc` and connection-class fields go as
 * the page has them, and a field the page lacks is left out (mautrix `httpclient/http.go:361-395`).
 * `__dyn` and `__csr` are the page's bitmaps, fixed for that page (`httpclient/configs.go:42-45`).
 * `__s` is chosen once per loaded page object and `__req` counts that page's requests in base 36,
 * the first sending `2` (`http.go:65,362,368`), so a reloaded page starts both again.
 */
export function envelope(sessionId: () => string = webSessionId): (page: StoredPage) => Envelope {
  const loads = new WeakMap<StoredPage, { readonly s: string; req: number }>();
  return (page) => {
    const load = loads.get(page) ?? { s: sessionId(), req: 1 };
    loads.set(page, load);
    load.req += 1;
    const fields: readonly (readonly [string, string | undefined])[] = [
      ["av", page.actorEimu],
      ["__user", page.eqmcUser],
      ["__a", "1"],
      ["__req", load.req.toString(36)],
      ["__hs", page.hasteSession],
      ["dpr", page.dpr],
      ["__ccg", page.connectionClass],
      ["__rev", page.spinR],
      ["__s", load.s],
      ["__hsi", page.hsi],
      ["__dyn", page.dyn],
      ["__csr", page.csr],
      ["__comet_req", page.cometReq],
      ["fb_dtsg", page.dtsg],
      ["jazoest", page.jazoest],
      ["lsd", page.lsd],
      ["__spin_r", page.spinR],
      ["__spin_b", page.spinB],
      ["__spin_t", page.spinT],
      ["__d", "www"],
    ];
    return Object.fromEntries(
      fields.flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
    );
  };
}
