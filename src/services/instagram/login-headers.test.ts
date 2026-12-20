import { describe, expect, test } from "bun:test";
import type { CdpParams, CdpSession } from "../../auth/cdp.ts";
import { allowedOf, browserHeaderValues } from "./login-headers.ts";

const GRAPHQL = new URL("https://www.instagram.com/api/graphql");
const PAGE = "https://www.instagram.com/direct/inbox/";

function events() {
  const listeners = new Map<string, Set<(params: CdpParams) => void>>();
  const session: CdpSession = {
    call: async () => ({}),
    on(method, listener) {
      const set = listeners.get(method) ?? new Set();
      listeners.set(method, set.add(listener));
      return () => set.delete(listener);
    },
  };
  const fire = (method: string, params: CdpParams) => {
    for (const listener of listeners.get(method) ?? []) listener(params);
  };
  return {
    session,
    sent: (params: CdpParams) => fire("Network.requestWillBeSent", params),
    extra: (requestId: string, headers: Record<string, string>) =>
      fire("Network.requestWillBeSentExtraInfo", { requestId, headers }),
  };
}

const navigation = (loaderId: string, requestId = loaderId) => ({
  requestId,
  loaderId,
  type: "Document",
  request: { url: PAGE, method: "GET", headers: {} },
});
const request = (requestId: string, method: string, url = GRAPHQL.href) => ({
  requestId,
  loaderId: "L1",
  type: "Fetch",
  request: { url, method, headers: {} },
});

describe("the login's passive header listener (#97 R2)", () => {
  test("joins a navigation's extra info by requestId, whether it comes before or after the request", () => {
    const before = events();
    const values = browserHeaderValues(before.session, GRAPHQL);
    before.extra("L1", { Accept: "text/html", "Accept-Language": "ko-KR" });
    before.sent(navigation("L1"));
    expect(values.of("L1")?.values).toEqual({
      navigationAccept: "text/html",
      acceptLanguage: "ko-KR",
    });

    const after = events();
    const later = browserHeaderValues(after.session, GRAPHQL);
    after.sent(navigation("L1"));
    after.extra("L1", { accept: "text/html", "accept-language": "ko-KR" });
    expect(later.of("L1")?.values).toEqual({
      navigationAccept: "text/html",
      acceptLanguage: "ko-KR",
    });
  });

  test("takes the document's own navigation only: a request whose requestId is not its loaderId never stands in", () => {
    const e = events();
    const values = browserHeaderValues(e.session, GRAPHQL);
    e.sent(navigation("L1"));
    e.extra("L1", { accept: "text/html", "accept-language": "ko-KR" });
    e.sent(navigation("L1", "R-sub"));
    e.extra("R-sub", { accept: "image/png", "accept-language": "en" });

    expect(values.of("L1")?.values).toEqual({
      navigationAccept: "text/html",
      acceptLanguage: "ko-KR",
    });
  });

  test("takes the accept of the document's FIRST GraphQL POST, never a GET or another URL", () => {
    const e = events();
    const values = browserHeaderValues(e.session, GRAPHQL);
    e.sent(navigation("L1"));
    e.extra("L1", { accept: "text/html", "accept-language": "ko-KR" });
    e.sent(request("R-get", "GET"));
    e.extra("R-get", { accept: "text/plain" });
    e.sent(request("R-other", "POST", "https://www.instagram.com/ajax/bz"));
    e.extra("R-other", { accept: "application/x-other" });
    e.sent(request("R-first", "POST"));
    e.extra("R-first", { accept: "*/*" });
    e.sent(request("R-second", "POST"));
    e.extra("R-second", { accept: "application/json" });

    expect(values.of("L1")?.values.fetchAccept).toBe("*/*");
  });

  test("gives nothing for a document whose navigation was not seen", () => {
    const e = events();
    expect(browserHeaderValues(e.session, GRAPHQL).of("L9")).toBeUndefined();
  });

  test("lets only accept, accept-language and sec-ch-prefers-color-scheme out, never a cookie", () => {
    expect(
      allowedOf({
        Cookie: "sessionid=secret",
        "X-CSRFToken": "token",
        Accept: "*/*",
        "Accept-Language": "ko-KR",
        "Sec-CH-Prefers-Color-Scheme": "dark",
        "User-Agent": "UA",
      }),
    ).toEqual({ accept: "*/*", "accept-language": "ko-KR", "sec-ch-prefers-color-scheme": "dark" });
  });
});
