import { afterEach, describe, expect, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { chatId } from "../../../core/types.ts";
import { CHALLENGE_TEXT } from "../login-check.ts";
import { COOKIES } from "../mock.test-support.ts";
import { igSession } from "../profile.ts";
import { HIDDEN_TEXT } from "./graphql.ts";
import { LOGGED_OUT_TEXT, pageHolder } from "./page.ts";
import { BOB_THREAD, startWebSession, type WebSession } from "./session.test-support.ts";
import { GRAPHQL_PATH, PAGE_PATH } from "./slide-mock.test-support.ts";

const INBOX = "PolarisDirectInboxQuery";
const SEND = "IGDirectTextSendMutation";
const BOB_CHAT = chatId(BOB_THREAD);
const json = (status: number, body: unknown) => Response.json(body, { status });

let s: WebSession;

afterEach(async () => {
  await s.stop();
});

describe("a GraphQL error of a browser login's session", () => {
  test.each<[string, Response | Readonly<Record<string, unknown>>, string, string]>([
    [
      "top-level 1675004",
      { error: 1675004, errorSummary: "slow" },
      "rate_limited",
      `Instagram asked termsg to slow down (${INBOX})`,
    ],
    [
      "errors[] 1675004",
      { errors: [{ code: 1675004, message: "slow" }] },
      "rate_limited",
      `Instagram asked termsg to slow down (${INBOX})`,
    ],
    ["1357001", { error: 1357001 }, "auth", LOGGED_OUT_TEXT],
    [
      "a login redirect",
      new Response(null, { status: 302, headers: { location: "/accounts/login/" } }),
      "auth",
      LOGGED_OUT_TEXT,
    ],
    [
      "a challenge redirect",
      new Response(null, { status: 302, headers: { location: "/challenge/AbC/" } }),
      "auth",
      CHALLENGE_TEXT,
    ],
    [
      "a checkpoint redirect",
      new Response(null, {
        status: 302,
        headers: { location: "https://www.instagram.com/checkpoint/1/" },
      }),
      "auth",
      CHALLENGE_TEXT,
    ],
    [
      "a cleared sessionid",
      new Response("{}", { headers: { "set-cookie": 'sessionid=""; Max-Age=0; Path=/' } }),
      "auth",
      LOGGED_OUT_TEXT,
    ],
    ["1357031", { error: 1357031 }, "unavailable", HIDDEN_TEXT],
    [
      "another error, by message",
      { errors: [{ message: "doc_id gone", code: 1 }] },
      "unavailable",
      `Instagram ${INBOX}: doc_id gone`,
    ],
    [
      "another error, by summary",
      { errors: [{ summary: "Query failed" }] },
      "unavailable",
      `Instagram ${INBOX}: Query failed`,
    ],
    [
      "HTTP 502",
      new Response("<html>bad gateway</html>", { status: 502 }),
      "network",
      "Instagram /api/graphql answered HTTP 502",
    ],
  ])("%s on the inbox maps to its kind and text", async (_, reply, kind, message) => {
    s = await startWebSession();
    s.slide.inject(INBOX, reply);
    expect(await rejection(s.adapter().listChats())).toMatchObject({ kind, message });
  });

  test("an HTTP 4xx without JSON shows its start with the sent secrets redacted", async () => {
    s = await startWebSession();
    s.slide.inject(
      INBOX,
      new Response(`<html>${COOKIES.sessionid} lsd-qa dtsg-qa ${"x".repeat(300)}`, { status: 403 }),
    );
    const shown = String(await rejection(s.adapter().listChats()));

    expect(shown).toContain(
      "Instagram /api/graphql answered HTTP 403: <html>[redacted] [redacted] [redacted] xxx",
    );
    expect(shown).not.toContain(COOKIES.sessionid);
    expect(shown).not.toContain("lsd-qa");
  });

  test("partial errors beside a usable thread are ignored", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    s.slide.inject("IGDThreadDetailQuery", {
      errors: [{ message: "a reaction failed to load" }],
      data: {
        get_slide_thread_nullable: { id: BOB_THREAD, as_ig_direct_thread: { id: BOB_THREAD } },
      },
    });

    expect(await adapter.fetchMessages(BOB_CHAT, { limit: 20 })).toEqual([]);
  });

  test("a long or unknown thread id gets a null thread and is unavailable", async () => {
    s = await startWebSession();
    const error = await rejection(
      s.adapter().fetchMessages(chatId("340282366841710300949128100000340001"), { limit: 20 }),
    );
    expect(error).toMatchObject({
      kind: "unavailable",
      message: "Instagram IGDThreadDetailQuery: mock refused: no such thread",
    });
  });
});

describe("code 1357004 reloads the inbox page and retries once", () => {
  test("stale page tokens: the page is loaded again and the retry carries the new ones", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    s.slide.tokens = { dtsg: "dtsg-2", lsd: "lsd-2" };

    expect(await adapter.listChats()).toHaveLength(1);
    expect(s.mock.requestsTo(PAGE_PATH)).toHaveLength(2);
    expect(s.mock.requestsTo(GRAPHQL_PATH).map((r) => r.form["lsd"])).toEqual([
      "lsd-qa",
      "lsd-qa",
      "lsd-2",
    ]);
  });

  test("a second 1357004 is unavailable without a third try", async () => {
    s = await startWebSession();
    s.slide.inject(INBOX, { error: 1357004 });
    s.slide.inject(INBOX, { error: 1357004 });

    expect(await rejection(s.adapter().listChats())).toMatchObject({
      kind: "unavailable",
      message: `Instagram ${INBOX} asked to reload the page again`,
    });
    expect(s.mock.requestsTo(GRAPHQL_PATH)).toHaveLength(2);
  });

  test("a send refused with 1357004 is sent again once, with the same offline threading id", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    s.slide.tokens = { dtsg: "dtsg-2", lsd: "lsd-2" };

    expect(await adapter.send(BOB_CHAT, "again")).toMatchObject({ text: "again" });
    const [first, second] = s.slide.variables(SEND);
    expect(second?.["offline_threading_id"]).toBe(first?.["offline_threading_id"]);
    expect(s.slide.threads[0]?.messages.filter((m) => m.text === "again")).toHaveLength(1);
  });

  test("concurrent reloads share one page request", async () => {
    s = await startWebSession();
    const holder = pageHolder(
      "https://www.instagram.com/direct/inbox/",
      igSession(s.ctx.credentials),
      s.mock.options.fetch,
      2,
    );
    const [a, b] = await Promise.all([holder.reload(), holder.reload()]);

    expect(a).toBe(b);
    expect(s.mock.requestsTo(PAGE_PATH)).toHaveLength(1);
  });

  test("a live adapter loads a page without the viewer twice, then reports a logout", async () => {
    s = await startWebSession();
    s.slide.pageViewer = false;

    expect(await rejection(s.adapter().listChats())).toMatchObject({
      kind: "auth",
      message: LOGGED_OUT_TEXT,
    });
    expect(s.mock.requestsTo(PAGE_PATH)).toHaveLength(2);
  });
});

describe("a send that may have left is never retried", () => {
  test.each<[string, Response, string]>([
    ["HTTP 500", new Response("oops", { status: 500 }), "uncertain"],
    ["HTTP 429", new Response("slow", { status: 429 }), "rate_limited"],
    ["a refusal", json(200, { errors: [{ message: "Thread is restricted" }] }), "not_sent"],
  ])("%s ends the send after one request", async (_, reply, kind) => {
    s = await startWebSession();
    s.slide.inject(SEND, reply);

    expect(await rejection(s.adapter().send(BOB_CHAT, "x"))).toMatchObject({ kind });
    expect(s.slide.variables(SEND)).toHaveLength(1);
  });

  test("a connection lost after the request left is uncertain", async () => {
    s = await startWebSession();
    const sends: Request[] = [];
    const adapter = s.adapter({
      ...s.mock.options,
      fetch: async (request) => {
        if ((await request.clone().text()).includes(SEND)) {
          sends.push(request);
          throw new TypeError("socket hang up");
        }
        return s.mock.options.fetch(request);
      },
    });

    expect(await rejection(adapter.send(BOB_CHAT, "x"))).toMatchObject({ kind: "uncertain" });
    expect(sends).toHaveLength(1);
  });
});

describe("the GraphQL session state", () => {
  test("a rotated csrftoken is saved and sent from the next request; the claim follows its header", async () => {
    s = await startWebSession();
    s.slide.inject(
      INBOX,
      new Response('{"data":{}}', {
        headers: { "set-cookie": "csrftoken=csrf-new; Path=/", "x-ig-set-www-claim": "hmac.AR-1" },
      }),
    );
    const adapter = s.adapter();
    await rejection(adapter.listChats());
    await adapter.listChats();

    expect(s.saved).toEqual([{ csrftoken: "csrf-new" }]);
    const second = s.mock.requestsTo(GRAPHQL_PATH)[1]?.headers;
    expect(second?.get("x-csrftoken")).toBe("csrf-new");
    expect(second?.get("x-ig-www-claim")).toBe("hmac.AR-1");
  });
});
