import { describe, expect, test } from "bun:test";
import { COOKIES } from "../mock.test-support.ts";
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
  test("take sec-ch-ua from the stored client hints, never the high-entropy ones", () => {
    const headers = browserHeaders(session({ clientHints: JSON.stringify(HINTS) }));
    expect(headers).toMatchObject({
      "sec-ch-ua": '"Chromium";v="141", "Aside";v="141", "Not?A_Brand";v="8"',
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"macOS"',
      "sec-ch-prefers-color-scheme": "light",
    });
    expect(Object.keys(headers)).not.toContain("sec-ch-ua-full-version-list");
    expect(Object.keys(headers)).not.toContain("sec-ch-ua-platform-version");
  });

  test.each([
    [MAC, '"macOS"'],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/139.0.0.0", '"Windows"'],
    ["Mozilla/5.0 (X11; Linux x86_64) Chrome/139.0.0.0", '"Linux"'],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) Chrome/139.0.0.0", '"Chrome OS"'],
  ])("derive the hints of an older credential from its UA: %s", (userAgent, platform) => {
    const major = /Chrome\/(\d+)/.exec(userAgent)?.[1] ?? "";
    expect(browserHeaders(igSession({ ...COOKIES, userAgent }))).toMatchObject({
      "sec-ch-ua": `"Not-A.Brand";v="99", "Google Chrome";v="${major}", "Chromium";v="${major}"`,
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": platform,
    });
  });

  test("send no client hints for a UA without a Chrome version, or hints with a quote", () => {
    const quoted = { ...HINTS, platform: 'mac"OS' };
    for (const headers of [
      browserHeaders(igSession({ ...COOKIES, userAgent: "Mozilla/5.0 (Fake) FakeBrowser/1.0" })),
      browserHeaders(session({ clientHints: JSON.stringify(quoted), userAgent: "Mozilla/5.0" })),
    ]) {
      expect(Object.keys(headers).filter((key) => key.startsWith("sec-ch"))).toEqual([]);
    }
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
      accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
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
