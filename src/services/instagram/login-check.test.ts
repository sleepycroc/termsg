import { describe, expect, test } from "bun:test";
import { AdapterError } from "../../core/errors.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { documentHeaders } from "./web/browser-headers.ts";
import { checkInbox, RATE_LIMITED_TEXT, SUSPENDED_TEXT, type InboxCheck } from "./login-check.ts";

const LOGIN = "https://www.instagram.com/accounts/login/";
const COOKIES = [
  { name: "sessionid", value: "s-1", domain: ".instagram.com" },
  { name: "sessionid", value: "other", domain: ".facebook.com" },
];
const HINTS = {
  brands: [{ brand: "Chromium", version: "159" }],
  platform: "macOS",
  mobile: false,
};

function check(reply: Response): Promise<InboxCheck> {
  return checkInbox({
    loginUrl: LOGIN,
    domain: "instagram.com",
    cookies: COOKIES,
    userAgent: "UA/1",
    hints: HINTS,
    values: undefined,
    fetch: async () => reply,
    signal: new AbortController().signal,
  });
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe("the inbox check of a browser login", () => {
  test("navigates like the browser: its cookies, UA, hints and header values as they are, and no redirect followed", async () => {
    const seen: Request[] = [];
    const values = { navigationAccept: "text/html,image/jxl", acceptLanguage: "ko-KR,ko;q=0.9" };
    await checkInbox({
      loginUrl: LOGIN,
      domain: "instagram.com",
      cookies: COOKIES,
      userAgent: "UA/1",
      hints: HINTS,
      values,
      fetch: async (request) => (seen.push(request), new Response("ok")),
      signal: new AbortController().signal,
    });
    expect(seen.map((r) => [r.url, r.redirect])).toEqual([
      ["https://www.instagram.com/direct/inbox/", "manual"],
    ]);
    expect(Object.fromEntries(seen[0]?.headers ?? [])).toEqual({
      ...documentHeaders({ jar: { sessionid: "s-1" }, userAgent: "UA/1", hints: HINTS, values }),
    });
    expect(seen[0]?.headers.get("sec-ch-ua")).toBe('"Chromium";v="159"');
    expect(seen[0]?.headers.get("accept")).toBe(values.navigationAccept);
    expect(seen[0]?.headers.get("accept-language")).toBe(values.acceptLanguage);
  });

  test("an AdapterError of the transport keeps its own text; anything else is the network text", async () => {
    const request = (error: unknown) =>
      checkInbox({
        loginUrl: LOGIN,
        domain: "instagram.com",
        cookies: COOKIES,
        userAgent: "UA/1",
        hints: HINTS,
        values: undefined,
        fetch: () => Promise.reject(error),
        signal: new AbortController().signal,
      });
    const own = new AdapterError("unavailable", "윈도우의 인스타 연결은 아직 지원하지 않아요");

    expect(await rejection(request(own))).toBe(own);
    expect(await rejection(request(new TypeError("reset")))).toMatchObject({
      kind: "network",
      message: "인스타 받은 편지함을 열지 못했어요",
    });
  });

  test.each<[string, Response, InboxCheck]>([
    ["the inbox page", new Response("inbox"), { kind: "ok" }],
    ["a redirect to another inbox URL", redirect("/direct/inbox/?x=1"), { kind: "ok" }],
    [
      "a challenge",
      redirect("/challenge/AbC/"),
      { kind: "challenge", url: "https://www.instagram.com/challenge/AbC/" },
    ],
    [
      "a checkpoint",
      redirect("https://www.instagram.com/checkpoint/1/"),
      { kind: "challenge", url: "https://www.instagram.com/checkpoint/1/" },
    ],
  ])("%s lets the login go on", async (_name, reply, expected) => {
    expect(await check(reply)).toEqual(expected);
  });

  test.each([
    ["a suspended account", redirect("/accounts/suspended/?next=/"), "auth", SUSPENDED_TEXT],
    ["HTTP 429", new Response(null, { status: 429 }), "rate_limited", RATE_LIMITED_TEXT],
    ["a redirect back to the login", redirect("/accounts/login/"), "auth", undefined],
    ["HTTP 500", new Response(null, { status: 500 }), "unavailable", undefined],
  ])("%s ends the login with its error", async (_name, reply, kind, text) => {
    const error = await rejection(check(reply));
    expect(error).toMatchObject({ kind });
    if (text !== undefined) expect(error).toMatchObject({ message: text });
  });
});
