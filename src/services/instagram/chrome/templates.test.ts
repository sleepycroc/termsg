import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ACCEPT_ENCODING, orderedHeaders, TEMPLATES } from "./templates.ts";

const named = (headers: [string, string][]) => headers.map(([name]) => name);
const sorted = (names: readonly string[]) => names.toSorted((a, b) => a.localeCompare(b));

describe("the header templates", () => {
  test.each(["navigate", "cors"])("a %s request goes out in its template's order", (mode) => {
    const template = TEMPLATES[mode]?.names ?? [];
    const every = new Headers(
      sorted(template).map((name) => [name, name === "sec-fetch-mode" ? mode : "v"]),
    );

    const out = orderedHeaders(every, mode === "cors" ? "POST" : "GET", 3);
    expect(named(out)).toEqual([...template]);
  });

  test("priority and accept-encoding are always set, content-length only with a body method", () => {
    const nav = new Map(orderedHeaders(new Headers({ "sec-fetch-mode": "navigate" }), "GET", 0));
    const cors = new Map(orderedHeaders(new Headers({ "sec-fetch-mode": "cors" }), "POST", 12));

    expect(nav.get("priority")).toBe("u=0, i");
    expect(cors.get("priority")).toBe("u=1, i");
    expect([nav.get("accept-encoding"), cors.get("accept-encoding")]).toEqual([
      ACCEPT_ENCODING,
      ACCEPT_ENCODING,
    ]);
    expect([nav.has("content-length"), cors.get("content-length")]).toEqual([false, "12"]);
  });

  test("the cookie goes out as one field per crumb, in the cookie's place", () => {
    const out = orderedHeaders(
      new Headers({
        "sec-fetch-mode": "navigate",
        cookie: "a=1; b=2;c=3",
        "accept-language": "en",
      }),
      "GET",
      0,
    );

    expect(out.slice(-5)).toEqual([
      ["accept-language", "en"],
      ["cookie", "a=1"],
      ["cookie", "b=2"],
      ["cookie", "c=3"],
      ["priority", "u=0, i"],
    ]);
  });

  test("a header no template names, or no known sec-fetch-mode, is an error", () => {
    expect(() =>
      orderedHeaders(new Headers({ "sec-fetch-mode": "navigate", "x-asbd-id": "1" }), "GET", 0),
    ).toThrow("인스타 크롬 헤더 템플릿에 없는 헤더예요: x-asbd-id");
    expect(() => orderedHeaders(new Headers({ accept: "*/*" }), "GET", 0)).toThrow(
      "인스타 크롬 헤더 템플릿에 없는 헤더예요: sec-fetch-mode (none)",
    );
  });

  test("the Chrome web fetch never touches the global fetch", async () => {
    for (const file of ["web-fetch.ts", "client.ts", "stream.ts", "templates.ts"]) {
      const source = await Bun.file(join(import.meta.dir, file)).text();
      expect(source).not.toMatch(/globalThis\.fetch|(?<![\w.])fetch\(/);
    }
  });
});
