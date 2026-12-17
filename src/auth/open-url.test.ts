import { afterEach, describe, expect, test } from "bun:test";
import { CLI_TEXTS } from "../config/accounts-env.ts";
import {
  GOOD_TOKEN,
  harness,
  loginService,
  rejectionOf,
  type Harness,
} from "../config/fixtures.test-support.ts";
import { runCli } from "../main.ts";
import { browserCommand, openInBrowser } from "./open-url.ts";

describe("browserCommand", () => {
  test("uses the platform's opener", () => {
    expect(browserCommand({}, "darwin")).toEqual(["open"]);
    expect(browserCommand({}, "linux")).toEqual(["xdg-open"]);
    expect(browserCommand({}, "win32")).toEqual(["cmd", "/c", "start", ""]);
  });

  test("TERMSG_BROWSER wins, split into its arguments", () => {
    expect(browserCommand({ TERMSG_BROWSER: " bun qa/login.ts --fast " }, "darwin")).toEqual([
      "bun",
      "qa/login.ts",
      "--fast",
    ]);
    expect(browserCommand({ TERMSG_BROWSER: "  " }, "linux")).toEqual(["xdg-open"]);
  });
});

describe("openInBrowser", () => {
  test("passes the URL as the last argument and rejects when the command fails", async () => {
    await openInBrowser("http://127.0.0.1/x", { TERMSG_BROWSER: "test -n" }, "linux");
    expect(
      await rejectionOf(openInBrowser("", { TERMSG_BROWSER: "test -n" }, "linux")),
    ).toMatchObject({
      message: "test exited with 1",
    });
  });
});

let current: Harness | undefined;
afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

describe("a browser that does not open", () => {
  test("is reported, and the login still finishes from the printed URL", async () => {
    const slack = loginService("slack", {
      run: async (ctx) => {
        await ctx.openUrl("http://127.0.0.1:9/authorize");
        return { token: GOOD_TOKEN };
      },
    });
    current = await harness({ services: [slack], answers: ["team-a", "", "client-1", ""] });
    const deps = { ...current.deps, openUrl: () => Promise.reject(new Error("no display")) };
    expect(await runCli(["connect", "slack"], deps)).toBe(0);
    expect(current.err).toContain(CLI_TEXTS.browserNotOpened("no display"));
  });
});
