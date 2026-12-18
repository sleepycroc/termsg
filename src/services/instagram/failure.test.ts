import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter, AdapterContext } from "../../core/adapter.ts";
import { rejection } from "../../core/fixtures.test-support.ts";
import { chatId } from "../../core/types.ts";
import { createInstagramAdapter } from "./adapter.ts";
import { USERAGENT_MISMATCH_TEXT } from "./failure.ts";
import {
  COOKIES,
  inbox,
  startInstagramMock,
  tempContext,
  type InstagramMock,
} from "./mock.test-support.ts";

const INBOX = "/api/v1/direct_v2/inbox/";
const SEND = "/api/v1/direct_v2/threads/broadcast/text/";
const BROWSER_UA = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";
const DEVICE = { mid: "mid-secret-1", ig_did: "did-secret-2" };
const CLAIM = "hmac.AR-claim-secret";

let mock: InstagramMock;
let ctx: AdapterContext & { cleanup(): Promise<void> };
let adapter: Adapter;

beforeEach(async () => {
  mock = startInstagramMock();
  const base = await tempContext();
  ctx = {
    ...base,
    credentials: { ...COOKIES, userAgent: BROWSER_UA, deviceCookies: JSON.stringify(DEVICE) },
  };
  adapter = createInstagramAdapter(ctx, mock.options);
});

afterEach(async () => {
  await adapter.close();
  await mock.stop();
  await ctx.cleanup();
});

const answer = (status: number, body: string, type = "application/json") =>
  new Response(body, { status, headers: { "content-type": type } });

describe("an Instagram refusal names its reason", () => {
  test("a 400 useragent mismatch asks to reconnect in Korean", async () => {
    mock.handle("GET", INBOX, () =>
      answer(400, JSON.stringify({ message: "useragent mismatch", status: "fail" })),
    );
    const error = await rejection(adapter.listChats());
    expect(error).toMatchObject({ kind: "unavailable", message: USERAGENT_MISMATCH_TEXT });
  });

  test.each([
    ["message", { message: "Blocked", error_type: "some_type" }, "Blocked"],
    ["error_type", { error_type: "invalid_request", error_title: "t" }, "invalid_request"],
    ["error_title", { message: "", error_title: "Not allowed" }, "Not allowed"],
    ["feedback_message", { feedback_message: "Try later" }, "Try later"],
  ])("a 4xx without a message shows %s", async (_, body, reason) => {
    mock.handle("GET", INBOX, () => answer(400, JSON.stringify({ ...body, status: "fail" })));
    const error = await rejection(adapter.listChats());
    expect(error).toMatchObject({ kind: "unavailable" });
    expect(String(error)).toEndWith(`answered HTTP 400: ${reason}`);
  });

  test('a 400 {"message":""} shows the status and the body', async () => {
    mock.handle("GET", INBOX, () => answer(400, '{"message":"","status":"fail"}'));
    const error = await rejection(adapter.listChats());
    expect(error).toMatchObject({ kind: "unavailable" });
    expect(String(error)).toEndWith('answered HTTP 400: {"message":"","status":"fail"}');
  });

  test("a body without a reason is cut to 200 characters with every sent secret redacted", async () => {
    let calls = 0;
    mock.handle("GET", INBOX, () => {
      calls += 1;
      if (calls === 1)
        return Response.json(inbox([]), { headers: { "x-ig-set-www-claim": CLAIM } });
      const echoed = [
        COOKIES.sessionid,
        decodeURIComponent(COOKIES.sessionid),
        COOKIES.csrftoken,
        DEVICE.mid,
        DEVICE.ig_did,
        CLAIM,
      ].join(" ");
      return answer(400, JSON.stringify({ status: "fail", echo: echoed, pad: "x".repeat(300) }));
    });
    await adapter.listChats();
    const shown = String(await rejection(adapter.listChats()));

    expect(shown).toContain("HTTP 400: ");
    expect(shown).toContain("[redacted]");
    for (const secret of [
      COOKIES.sessionid,
      decodeURIComponent(COOKIES.sessionid).slice("111".length),
      COOKIES.csrftoken,
      DEVICE.mid,
      DEVICE.ig_did,
      CLAIM,
    ]) {
      expect(shown).not.toContain(secret);
    }
    expect(shown.slice(shown.indexOf("HTTP 400: ") + "HTTP 400: ".length)).toHaveLength(200);
  });

  test("a 4xx HTML page is unavailable with its start; a 5xx stays a network error", async () => {
    const page = `<!DOCTYPE html><html><body>${"Sorry ".repeat(60)}</body></html>`;
    mock.handle("GET", INBOX, () => answer(403, page, "text/html"));
    const refused = await rejection(adapter.listChats());
    expect(refused).toMatchObject({ kind: "unavailable" });
    expect(String(refused)).toEndWith(`answered HTTP 403: ${page.slice(0, 200)}`);

    mock.handle("GET", INBOX, () => answer(502, page, "text/html"));
    expect(await rejection(adapter.listChats())).toMatchObject({ kind: "network" });
  });

  test("a refused send on the web profile is not_sent with Instagram's reason", async () => {
    mock.handle("POST", SEND, () =>
      answer(400, JSON.stringify({ message: "Thread is restricted", status: "fail" })),
    );
    const error = await rejection(adapter.send(chatId("T1"), "x"));
    expect(error).toMatchObject({ kind: "not_sent" });
    expect(String(error)).toContain("Thread is restricted");
    expect(mock.requestsTo(SEND)).toHaveLength(1);
  });
});
