import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Adapter, AdapterContext, Credentials } from "../../core/adapter.ts";
import { chatId } from "../../core/types.ts";
import { createInstagramAdapter } from "./adapter.ts";
import {
  COOKIES,
  eventLog,
  inbox,
  startInstagramMock,
  tempContext,
  thread,
  type InstagramMock,
  type RecordedRequest,
} from "./mock.test-support.ts";
import { IG_PROFILE } from "./profile.ts";
import { createInstagramService } from "./service.ts";

const INBOX = "/api/v1/direct_v2/inbox/";
const THREAD = "/api/v1/direct_v2/threads/T1/";
const SEND = "/api/v1/direct_v2/threads/broadcast/text/";
const BROWSER_UA = "Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";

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

const paths = (requests: readonly RecordedRequest[]) => requests.map((r) => r.target.pathname);
const ALL_PATHS = [INBOX, INBOX, THREAD, SEND, INBOX, THREAD];

describe("a browser login's session uses the web API", () => {
  test("verify passes against the enforcing mock (the mobile host refuses a browser UA)", async () => {
    const credentials = { ...COOKIES, userAgent: BROWSER_UA };
    const ctx = { ...base, credentials };
    expect(await createInstagramService(mock.options).verify(ctx)).toEqual({
      account: "owner.ig",
    });
    expect(mock.requests.map((r) => r.target.origin)).toEqual(["https://www.instagram.com"]);
  });

  test("verify, list, thread, send and polling all go to www with the web headers", async () => {
    const requests = await everyCall({ ...COOKIES, userAgent: BROWSER_UA });

    expect(paths(requests)).toEqual(ALL_PATHS);
    for (const request of requests) {
      expect(request.target.origin).toBe("https://www.instagram.com");
      expect(Object.fromEntries(request.headers)).toMatchObject({
        "user-agent": BROWSER_UA,
        "x-ig-app-id": "936619743392459",
        "x-csrftoken": COOKIES.csrftoken,
        "x-requested-with": "XMLHttpRequest",
        "x-asbd-id": "129477",
        "x-ig-www-claim": "0",
        referer: "https://www.instagram.com/",
        origin: "https://www.instagram.com",
        accept: "*/*",
        "sec-fetch-dest": "empty",
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        cookie: `sessionid=${COOKIES.sessionid}; csrftoken=${COOKIES.csrftoken}; ds_user_id=111`,
      });
      expect(request.headers.has("x-ig-capabilities")).toBe(false);
      expect(request.headers.has("x-ig-connection-type")).toBe(false);
    }
    const [send] = mock.requestsTo(SEND);
    expect(Object.keys(send?.form ?? {}).toSorted()).toEqual([
      "action",
      "client_context",
      "mutation_token",
      "offline_threading_id",
      "text",
      "thread_ids",
    ]);
  });

  test("X-IG-WWW-Claim starts at 0 and then follows x-ig-set-www-claim", async () => {
    let calls = 0;
    mock.handle("GET", INBOX, () => {
      calls += 1;
      const claim = calls === 1 ? "hmac.AR-claim-1" : "hmac.AR-claim-2";
      return Response.json(inbox([]), { headers: { "x-ig-set-www-claim": claim } });
    });
    const ctx = { ...base, credentials: { ...COOKIES, userAgent: BROWSER_UA } };
    adapter = createInstagramAdapter(ctx, mock.options);
    await adapter.listChats();
    await adapter.listChats();
    await adapter.listChats();

    expect(mock.requests.map((r) => r.headers.get("x-ig-www-claim"))).toEqual([
      "0",
      "hmac.AR-claim-1",
      "hmac.AR-claim-2",
    ]);
  });
});

describe("the mock enforces Instagram's host and client pairing", () => {
  const WEB = {
    "User-Agent": BROWSER_UA,
    "X-IG-App-ID": "936619743392459",
    "X-CSRFToken": "c",
  };
  const APP = { "User-Agent": IG_PROFILE.userAgent, "X-IG-App-ID": IG_PROFILE.appId };
  test.each([
    ["the old profile: a browser UA on the mobile host", "i", { ...APP, "User-Agent": BROWSER_UA }],
    ["the web app id on the mobile host", "i", { ...APP, "X-IG-App-ID": WEB["X-IG-App-ID"] }],
    ["the app UA on the web host", "www", { ...WEB, "User-Agent": IG_PROFILE.userAgent }],
    ["the mobile app id on the web host", "www", { ...WEB, "X-IG-App-ID": IG_PROFILE.appId }],
    ["no csrf header on the web host", "www", { ...WEB, "X-CSRFToken": "" }],
  ])("refuses %s with 400 useragent mismatch", async (_, host, headers) => {
    const url = `https://${host}.instagram.com${INBOX}`;
    const response = await mock.options.fetch(new Request(url, { headers }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ message: "useragent mismatch", status: "fail" });
  });

  test.each([
    ["i", APP],
    ["www", WEB],
  ])("lets a matching pair through to %s", async (host, headers) => {
    const response = await mock.options.fetch(
      new Request(`https://${host}.instagram.com${INBOX}`, { headers }),
    );
    expect(response.status).toBe(200);
  });
});

describe("a session without a browser UA keeps the mobile API", () => {
  test.each([
    ["typed cookies", {}],
    ["a stored Instagram app UA", { userAgent: IG_PROFILE.userAgent }],
    ["a stored UA with a line break", { userAgent: `${BROWSER_UA}\r\nX-Evil: 1` }],
  ])("%s: every call goes to i.instagram.com with the Android UA", async (_, extra) => {
    const requests = await everyCall({ ...COOKIES, ...extra });

    expect(paths(requests)).toEqual(ALL_PATHS);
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
