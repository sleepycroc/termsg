import { afterEach, describe, expect, test } from "bun:test";
import { chatId } from "../../../core/types.ts";
import { createInstagramAdapter } from "../adapter.ts";
import { COOKIES, startInstagramMock, tempContext } from "../mock.test-support.ts";
import {
  BOB_THREAD,
  BROWSER_UA,
  startWebSession,
  WEB_HINTS,
  WEB_VALUES,
  type WebSession,
} from "./session.test-support.ts";
import { PAGE } from "./slide-fixtures.test-support.ts";
import { GRAPHQL_PATH, PAGE_PATH } from "./slide-mock.test-support.ts";

const HEADER_VALUES_TEXT =
  "인스타 연결을 새로 하면 브라우저와 같은 헤더를 보내요. /연결 인스타 를 다시 해 주세요";

let s: WebSession | undefined;

afterEach(async () => {
  await s?.stop();
  s = undefined;
});

const BOB_CHAT = chatId(BOB_THREAD);

describe("the header values of a browser login's session (#97)", () => {
  test("every GraphQL call carries the browser UA, the cookies and the login browser's values", async () => {
    const session = await startWebSession();
    s = session;
    const adapter = session.adapter();
    await adapter.listChats();
    await adapter.send(BOB_CHAT, "x");

    const [page] = session.mock.requestsTo(PAGE_PATH);
    expect(Object.fromEntries(page?.headers ?? [])).toMatchObject({
      accept: WEB_VALUES.navigationAccept,
      "accept-language": WEB_VALUES.acceptLanguage,
      "sec-ch-prefers-color-scheme": "dark",
      "viewport-width": String(WEB_HINTS.innerWidth),
    });
    for (const request of session.mock.requestsTo(GRAPHQL_PATH)) {
      expect(Object.fromEntries(request.headers)).toMatchObject({
        "user-agent": BROWSER_UA,
        cookie: `sessionid=${COOKIES.sessionid}; csrftoken=${COOKIES.csrftoken}; ds_user_id=111; mid=mid-1`,
        "x-asbd-id": "359341",
        accept: WEB_VALUES.fetchAccept,
        "accept-language": WEB_VALUES.acceptLanguage,
        "sec-ch-ua": '"Chromium";v="140", "Not/A)Brand";v="8"',
        "sec-ch-ua-platform": '"macOS"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-prefers-color-scheme": "dark",
        "viewport-width": String(WEB_HINTS.innerWidth),
        dpr: "2",
        "x-ig-www-claim": "0",
        origin: "https://www.instagram.com",
        referer: "https://www.instagram.com/direct/inbox/",
        "sec-fetch-site": "same-origin",
      });
      expect(request.form).toMatchObject({ __user: PAGE.userId, av: PAGE.eimu });
    }
    expect(session.logs).toEqual([]);
  });

  test("a session stored before #97 keeps Chrome's defaults, sends no client hints and says once to connect again", async () => {
    const session = await startWebSession(undefined, {});
    s = session;
    await session.adapter().listChats();

    const [page] = session.mock.requestsTo(PAGE_PATH);
    const [graphql] = session.mock.requestsTo(GRAPHQL_PATH);
    expect(page?.headers.get("accept")).toBe(
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
    );
    expect(graphql?.headers.get("accept")).toBe("*/*");
    for (const request of [page, graphql]) {
      expect(request?.headers.get("accept-language")).toBe("en-US,en;q=0.9");
      expect(
        [...(request?.headers.keys() ?? [])].filter((name) => name.startsWith("sec-ch")),
      ).toEqual([]);
      expect(request?.headers.get("dpr")).toBe("1");
      expect(request?.headers.get("viewport-width")).toBe("1920");
    }
    expect(session.logs).toEqual([HEADER_VALUES_TEXT]);
  });

  test("a manual-entry mobile session never logs the hint to connect again", async () => {
    const mock = startInstagramMock();
    const temp = await tempContext();
    const logs: string[] = [];
    const ctx = { ...temp, credentials: { ...COOKIES }, log: (line: string) => logs.push(line) };
    const adapter = createInstagramAdapter(ctx, mock.options);
    try {
      await adapter.listChats().catch(() => undefined);
    } finally {
      await adapter.close();
      await mock.stop();
      await temp.cleanup();
    }
    expect(logs).not.toContain(HEADER_VALUES_TEXT);
  });
});
