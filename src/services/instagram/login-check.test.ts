import { describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { checkInbox, RATE_LIMITED_TEXT, SUSPENDED_TEXT, type InboxCheck } from "./login-check.ts";

const LOGIN = "https://www.instagram.com/accounts/login/";
const COOKIES = [
  { name: "sessionid", value: "s-1", domain: ".instagram.com" },
  { name: "sessionid", value: "other", domain: ".facebook.com" },
];

function check(reply: Response): Promise<InboxCheck> {
  return checkInbox({
    loginUrl: LOGIN,
    domain: "instagram.com",
    cookies: COOKIES,
    userAgent: "UA/1",
    fetch: async () => reply,
    signal: new AbortController().signal,
  });
}

const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });

describe("the inbox check of a browser login", () => {
  test("sends only the session's cookies and the UA, and does not follow redirects", async () => {
    const seen: Request[] = [];
    await checkInbox({
      loginUrl: LOGIN,
      domain: "instagram.com",
      cookies: COOKIES,
      userAgent: "UA/1",
      fetch: async (request) => (seen.push(request), new Response("ok")),
      signal: new AbortController().signal,
    });
    expect(
      seen.map((r) => [r.url, r.redirect, r.headers.get("cookie"), r.headers.get("user-agent")]),
    ).toEqual([["https://www.instagram.com/direct/inbox/", "manual", "sessionid=s-1", "UA/1"]]);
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
