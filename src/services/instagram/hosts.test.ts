import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter, AdapterContext, Credentials } from "../../core/adapter.ts";
import { chatId } from "../../core/types.ts";
import { createInstagramAdapter } from "./adapter.ts";
import {
  COOKIES,
  eventLog,
  inbox,
  NOT_FOUND_PAGE,
  startInstagramMock,
  tempContext,
  thread,
  type InstagramMock,
  type RecordedRequest,
} from "./mock.test-support.ts";
import { IG_PROFILE } from "./profile.ts";
import { createInstagramService } from "./service.ts";
import { BROWSER_UA } from "./web/session.test-support.ts";

const INBOX = "/api/v1/direct_v2/inbox/";
const THREAD = "/api/v1/direct_v2/threads/T1/";
const SEND = "/api/v1/direct_v2/threads/broadcast/text/";

let mock: InstagramMock;
let base: AdapterContext & { cleanup(): Promise<void> };
let adapter: Adapter | undefined;

beforeEach(async () => {
  mock = startInstagramMock();
  base = await tempContext();
  const items = [{ id: "a", user: "222", second: 1, text: "hi" }];
  mock.handle("GET", INBOX, () => inbox([thread("T1", items)]));
  mock.handle("GET", THREAD, () => ({ status: "ok", thread: thread("T1", items) }));
  mock.handle("POST", SEND, () => ({ status: "ok", payload: { item_id: "s", timestamp: "2" } }));
});

afterEach(async () => {
  await adapter?.close();
  adapter = undefined;
  await mock.stop();
  await base.cleanup();
});

/** verify, list, open a thread, send, then one inbox and one thread poll. */
async function everyCall(credentials: Credentials): Promise<readonly RecordedRequest[]> {
  const ctx = { ...base, credentials };
  await createInstagramService(mock.options).verify(ctx);
  const opened = createInstagramAdapter(ctx, mock.options);
  adapter = opened;
  await opened.listChats();
  await opened.fetchMessages(chatId("T1"), { limit: 20 });
  await opened.send(chatId("T1"), "yo");
  opened.subscribe(eventLog().listener);
  await mock.waits.tick(30_000);
  await mock.waits.tick(10_000);
  return mock.requests;
}

describe("Direct v2 REST lives only on the mobile host", () => {
  test("www answers /api/v1/direct_v2/inbox/ with the logged-out 404 page the owner saw", async () => {
    const headers = {
      "User-Agent": BROWSER_UA,
      "X-IG-App-ID": "936619743392459",
      "X-CSRFToken": "c",
    };
    const response = await mock.options.fetch(
      new Request(`https://www.instagram.com${INBOX}`, { headers }),
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toStartWith("text/html");
    expect(await response.text()).toBe(NOT_FOUND_PAGE);
  });

  const APP = { "User-Agent": IG_PROFILE.userAgent, "X-IG-App-ID": IG_PROFILE.appId };
  test.each([
    ["a browser UA", { ...APP, "User-Agent": BROWSER_UA }],
    ["the web app id", { ...APP, "X-IG-App-ID": "936619743392459" }],
  ])("the mobile host refuses %s with 400 useragent mismatch", async (_, headers) => {
    const response = await mock.options.fetch(
      new Request(`https://i.instagram.com${INBOX}`, { headers }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: "useragent mismatch", status: "fail" });
  });
});

describe("a manual-entry session keeps the mobile API", () => {
  test.each([
    ["typed cookies", {}],
    ["a stored Instagram app UA", { userAgent: IG_PROFILE.userAgent }],
    ["a stored UA with a line break", { userAgent: `${BROWSER_UA}\r\nX-Evil: 1` }],
  ])("%s: every call goes to i.instagram.com with the Android UA", async (_, extra) => {
    const requests = await everyCall({ ...COOKIES, ...extra });

    expect(requests.map((r) => r.target.pathname)).toEqual([
      INBOX,
      INBOX,
      THREAD,
      SEND,
      INBOX,
      THREAD,
    ]);
    for (const request of requests) {
      expect(request.target.origin).toBe("https://i.instagram.com");
      expect(Object.fromEntries(request.headers)).toMatchObject({
        "user-agent": IG_PROFILE.userAgent,
        "x-ig-app-id": IG_PROFILE.appId,
        "x-ig-capabilities": IG_PROFILE.capabilities,
      });
      expect(request.headers.has("x-ig-www-claim")).toBe(false);
    }
    expect(mock.requestsTo(SEND)[0]?.form["_uuid"]).toMatch(/^[0-9a-f-]{36}$/);
  });
});
