import { describe, expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import { CLIENT_HINTS } from "./login-page.ts";

const DATA = {
  brands: [{ brand: "Chromium", version: "159" }],
  platform: "macOS",
  mobile: false,
};

/** Runs the page script against stub globals, as `Runtime.evaluate` runs it in the login page. */
function readWith(dark: boolean, userAgentData: unknown = DATA): unknown {
  const navigator = { userAgentData, maxTouchPoints: 5 };
  const window = { devicePixelRatio: 2, innerWidth: 1366 };
  const matchMedia = (query: string) => ({
    matches: query === "(prefers-color-scheme: dark)" && dark,
  });
  const text: unknown = runInNewContext(CLIENT_HINTS, { navigator, window, matchMedia });
  return typeof text === "string" && text !== "" ? JSON.parse(text) : text;
}

describe("the login page's client hints script (#97 R3, R7)", () => {
  test("reads the color scheme from the prefers-color-scheme media query, with the page traits", () => {
    expect(readWith(true)).toEqual({
      ...DATA,
      maxTouchPoints: 5,
      devicePixelRatio: 2,
      innerWidth: 1366,
      colorScheme: "dark",
    });
    expect(readWith(false)).toMatchObject({ colorScheme: "light" });
  });

  test("gives nothing where the page has no userAgentData", () => {
    expect(readWith(true, null)).toBe("");
  });
});
