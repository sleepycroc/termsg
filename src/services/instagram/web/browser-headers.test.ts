import { describe, expect, test } from "bun:test";
import { COOKIES } from "../mock.test-support.ts";
import { orderedHeaders } from "../chrome/templates.ts";
import { igSession } from "../profile.ts";
import { browserHeaders, documentHeaders } from "./browser-headers.ts";

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/141.0.0.0 Safari/537.36";
const HINTS = {
  brands: [
    { brand: "Chromium", version: "141" },
    { brand: "Aside", version: "141" },
    { brand: "Not?A_Brand", version: "8" },
  ],
  platform: "macOS",
  mobile: false,
};
const session = (more: Record<string, string> = {}) =>
  igSession({ ...COOKIES, userAgent: MAC, ...more });

describe("the headers of a browser login's requests", () => {
  test("take sec-ch-ua and the color scheme from the stored client hints, never the high-entropy ones", () => {
    const stored = { ...HINTS, maxTouchPoints: 0, devicePixelRatio: 2, colorScheme: "dark" };
    const headers = browserHeaders(session({ clientHints: JSON.stringify(stored) }));
    expect(headers).toMatchObject({
      "sec-ch-ua": '"Chromium";v="141", "Aside";v="141", "Not?A_Brand";v="8"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
      "sec-ch-prefers-color-scheme": "dark",
      dpr: "2",
    });
    expect(Object.keys(headers)).not.toContain("sec-ch-ua-full-version-list");
    expect(Object.keys(headers)).not.toContain("sec-ch-ua-platform-version");
  });

  test("a web session without stored hints sends no sec-ch-ua* at all, never a list made from its UA (#97 R6)", () => {
    const quoted = { ...HINTS, platform: 'mac"OS' };
    for (const headers of [
      browserHeaders(session()),
      documentHeaders(session()),
      browserHeaders(session({ clientHints: JSON.stringify(quoted) })),
    ]) {
      expect(Object.keys(headers).filter((key) => key.startsWith("sec-ch"))).toEqual([]);
    }
  });

  test("the helper's templates take a request without the sec-ch-ua* names, and still refuse an unknown one", () => {
    const page = new Headers(documentHeaders(session()));
    const sent = orderedHeaders(page, "GET", 0).map(([name]) => name);
    expect(sent.filter((name) => name.startsWith("sec-ch"))).toEqual([]);
    expect(sent).toContain("accept-language");

    const api = new Headers({ ...browserHeaders(session()), "sec-fetch-mode": "cors" });
    expect(orderedHeaders(api, "POST", 1).map(([name]) => name)).toContain("x-asbd-id");

    page.set("x-unknown", "1");
    expect(() => orderedHeaders(page, "GET", 0)).toThrow(
      "인스타 크롬 헤더 템플릿에 없는 헤더예요: x-unknown",
    );
  });

  test("take accept and accept-language from the stored values, else Chrome's accept and en-US", () => {
    const values = {
      navigationAccept: "text/html,image/jxl,*/*;q=0.8",
      fetchAccept: "application/json",
      acceptLanguage: "ko-KR,ko;q=0.9",
    };
    const stored = session({ headerValues: JSON.stringify(values) });
    expect(documentHeaders(stored)).toMatchObject({
      accept: values.navigationAccept,
      "accept-language": values.acceptLanguage,
    });
    expect(browserHeaders(stored)["accept-language"]).toBe(values.acceptLanguage);
    expect(documentHeaders(session())).toMatchObject({
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
      "accept-language": "en-US,en;q=0.9",
    });
    const broken = session({
      headerValues: JSON.stringify({ ...values, acceptLanguage: "a\r\nb" }),
    });
    expect(documentHeaders(broken)["accept-language"]).toBe("en-US,en;q=0.9");
  });

  test("take viewport-width from the wd cookie, else the browser's innerWidth, else 1920", () => {
    const hints = JSON.stringify({ ...HINTS, innerWidth: 1366 });
    const jar = JSON.stringify({ ...COOKIES, wd: "1440x900" });
    expect(browserHeaders(session({ clientHints: hints, cookieJar: jar }))["viewport-width"]).toBe(
      "1440",
    );
    expect(documentHeaders(session({ clientHints: hints }))["viewport-width"]).toBe("1366");
    expect(browserHeaders(session())["viewport-width"]).toBe("1920");
  });

  test("take dpr and viewport-width from the dpr and wd cookies, else 1 and 1920", () => {
    expect(browserHeaders(session())).toMatchObject({ dpr: "1", "viewport-width": "1920" });
    const jar = JSON.stringify({ ...COOKIES, dpr: "2", wd: "1440x900" });
    expect(browserHeaders(session({ cookieJar: jar }))).toMatchObject({
      dpr: "2",
      "viewport-width": "1440",
      "x-asbd-id": "359341",
      "accept-language": "en-US,en;q=0.9",
      cookie: `sessionid=${COOKIES.sessionid}; csrftoken=${COOKIES.csrftoken}; ds_user_id=111; dpr=2; wd=1440x900`,
    });
  });

  test("a document request is a top-level navigation without API headers", () => {
    const headers = documentHeaders(session());
    expect(headers).toMatchObject({
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
      "sec-fetch-site": "none",
      "sec-fetch-user": "?1",
      "upgrade-insecure-requests": "1",
    });
    const keys = Object.keys(headers).map((key) => key.toLowerCase());
    for (const api of ["x-csrftoken", "x-ig-app-id", "x-fb-lsd", "x-ig-www-claim", "x-asbd-id"]) {
      expect(keys).not.toContain(api);
    }
  });
});
