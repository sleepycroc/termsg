import { describe, expect, test } from "bun:test";
import { jarHeader, jarOf, mergeSetCookies, parseJar } from "./cookie-jar.ts";

const NOW = Date.parse("2026-12-19T00:00:00Z");
const JAR = { sessionid: "s", csrftoken: "c", rur: '"OLD\\054111"' };
const setting = (...lines: string[]) => {
  const headers = new Headers();
  for (const line of lines) headers.append("set-cookie", line);
  return new Response(null, { headers });
};

describe("merging Set-Cookie into the jar", () => {
  test.each([
    ["Max-Age=0", "csrftoken=x; Max-Age=0; Path=/"],
    ["a negative Max-Age", "csrftoken=x; Max-Age=-1"],
    ["a past Expires without Max-Age", "csrftoken=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT"],
  ])("%s deletes the cookie", (_, line) => {
    expect(mergeSetCookies(JAR, setting(line), NOW)).toEqual({ sessionid: "s", rur: JAR.rur });
  });

  test("Max-Age wins over a past Expires", () => {
    const line = "csrftoken=new; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT";
    expect(mergeSetCookies(JAR, setting(line), NOW)["csrftoken"]).toBe("new");
  });

  test("a quoted rur is kept verbatim and a new cookie joins at the end", () => {
    const merged = mergeSetCookies(
      JAR,
      setting('rur="NAO\\054111\\0542:bb"; Domain=.instagram.com; HttpOnly', "wd=1440x900"),
      NOW,
    );
    expect(jarHeader(merged)).toBe(
      'sessionid=s; csrftoken=c; rur="NAO\\054111\\0542:bb"; wd=1440x900',
    );
  });

  test("nothing new gives back the same jar; an unusable value is skipped", () => {
    expect(mergeSetCookies(JAR, setting("csrftoken=c", "bad=has space", "=x"), NOW)).toBe(JAR);
  });
});

describe("the jar a browser login stores", () => {
  const cookie = (name: string, value: string, domain = ".instagram.com") => ({
    name,
    value,
    domain,
  });

  test("keeps every instagram.com cookie, also of subdomains, and nothing else", () => {
    const jar = jarOf(
      [
        cookie("sessionid", "s"),
        cookie("ig_nrcb", "1", "www.instagram.com"),
        cookie("datr", "fb", ".facebook.com"),
        cookie("ps_l", "0", "notinstagram.com"),
        cookie("empty", ""),
      ],
      "instagram.com",
    );
    expect(jar).toEqual({ sessionid: "s", ig_nrcb: "1" });
  });

  test("a realistic jar serializes to under 2 KB", () => {
    const names = ["csrftoken", "datr", "ig_did", "ig_nrcb", "mid", "ps_l", "ps_n", "wd", "dpr"];
    const cookies = [
      cookie("sessionid", `1234567890%3A${"A".repeat(30)}%3A12%3A${"B".repeat(60)}`),
      cookie("ds_user_id", "1234567890"),
      cookie("rur", `"CLN\\0541234567890\\0541797000000:01f${"c".repeat(64)}"`),
      cookie("shbid", `"1234\\0541234567890\\0541797000000:01f${"d".repeat(64)}"`),
      cookie("shbts", `"1766000000\\0541234567890\\0541797000000:01f${"e".repeat(64)}"`),
      ...names.map((name) => cookie(name, "x".repeat(40))),
    ];
    expect(Buffer.byteLength(JSON.stringify(jarOf(cookies, "instagram.com")))).toBeLessThan(2048);
  });

  test("a stored jar that is not name-to-value JSON counts as none", () => {
    expect(parseJar('{"a b":"1"}')).toBeUndefined();
    expect(parseJar('{"a":"has space"}')).toBeUndefined();
    expect(parseJar("[1]")).toBeUndefined();
    expect(parseJar('{"a":"1","b":2}')).toEqual({ a: "1" });
  });
});
