import { afterEach, describe, expect, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { chatId, messageId } from "../../../core/types.ts";
import { COOKIES } from "../mock.test-support.ts";
import { NO_TOKENS_TEXT } from "./verdicts.ts";
import {
  BOB_THREAD,
  bobThread,
  BROWSER_UA,
  startWebSession,
  text,
  WEB_VALUES,
  type WebSession,
} from "./session.test-support.ts";
import { PAGE, slidePage } from "./slide-fixtures.test-support.ts";
import { BOB, GRAPHQL_PATH, OWNER, PAGE_PATH } from "./slide-mock.test-support.ts";

let s: WebSession;

afterEach(async () => {
  await s.stop();
});

const BOB_CHAT = chatId(BOB_THREAD);
const paths = () => s.mock.requests.map((r) => `${r.target.host}${r.target.pathname}`);

describe("verify with a browser login's session", () => {
  test("reads the inbox over GraphQL on www and names the page's viewer", async () => {
    s = await startWebSession();

    expect(await s.verify()).toEqual({ account: "owner.ig" });
    expect(paths()).toEqual([`www.instagram.com${PAGE_PATH}`, `www.instagram.com${GRAPHQL_PATH}`]);
    expect(s.slide.names()).toEqual(["PolarisDirectInboxQuery"]);
  });

  test("falls back to the first thread's viewer username, then to ds_user_id", async () => {
    s = await startWebSession();
    const unnamed = slidePage({ tokens: s.slide.tokens, viewer: true }).replace(
      ',"username":"owner.ig"',
      "",
    );
    s.mock.handle("GET", PAGE_PATH, () => new Response(unnamed));
    expect(await s.verify()).toEqual({ account: OWNER.username });

    s.slide.threads.length = 0;
    expect(await s.verify()).toEqual({ account: COOKIES.ds_user_id });
  });

  test("a successful first load writes nothing to the log (the owner's screen during a connect)", async () => {
    s = await startWebSession();
    await s.verify();
    await s.adapter().listChats();

    expect(s.mock.requestsTo(PAGE_PATH)).toHaveLength(2);
    expect(s.logs).toEqual([]);
  });

  test("an empty inbox still verifies", async () => {
    s = await startWebSession([]);
    expect(await s.verify()).toEqual({ account: "owner.ig" });
  });

  test("a page with tokens but no viewer is no logout: the GraphQL inbox decides", async () => {
    s = await startWebSession();
    s.slide.pageViewer = false;

    expect(await s.verify()).toEqual({ account: OWNER.username });
    expect(s.mock.requestsTo(PAGE_PATH)).toHaveLength(1);
  });

  test("a page without tokens fails verify with what the page held, and no secret", async () => {
    s = await startWebSession();
    s.slide.pageTokens = false;
    const error = await rejection(s.verify());

    expect(error).toMatchObject({ kind: "unavailable" });
    const message = error instanceof Error ? error.message : "";
    expect(message).toStartWith(`${NO_TOKENS_TEXT} [source http; HTTP 200; path /direct/inbox/;`);
    expect(message).toContain("entries PolarisViewer,CurrentUserInitialData,IGDMqttWebDeviceID");
    for (const secret of Object.values(COOKIES)) expect(message).not.toContain(secret);
    expect(s.mock.requestsTo(GRAPHQL_PATH)).toHaveLength(0);
  });
});

describe("the chat list of a browser login's session", () => {
  test("shows each thread under its short id with the participants, last message and its time", async () => {
    s = await startWebSession();
    const [chat] = await s.adapter().listChats();

    expect(chat).toMatchObject({ id: BOB_THREAD, title: BOB.fullName, unread: 0 });
    expect(chat?.lastMessage).toMatchObject({ text: "yo", fromMe: true, sentAt: new Date(2_000) });
  });

  test.each([
    ["marked unread", { markedUnread: true }, 1],
    ["read up to an older message", { readMs: 1_000 }, 1],
    ["read up to the last activity", { readMs: 2_000 }, 0],
    ["the owner has no read receipt", { noReceipt: true }, 1],
  ])("is unread when %s", async (_, more, unread) => {
    s = await startWebSession([bobThread(more)]);
    const [chat] = await s.adapter().listChats();
    expect(chat?.unread).toBe(unread);
  });

  test("lists a pinned thread once, though it is in both the folder and the pinned list", async () => {
    s = await startWebSession([bobThread({ pinned: true })]);
    const chats = await s.adapter().listChats();
    expect(chats.map((chat): string => chat.id)).toEqual([BOB_THREAD]);
  });

  test("marks the owner's message as theirs through IG_USER_EIMU when the thread names no viewer", async () => {
    s = await startWebSession([bobThread({ noViewer: true })]);
    const [chat] = await s.adapter().listChats();
    expect(chat?.lastMessage).toMatchObject({ text: "yo", fromMe: true });
  });

  test("uses thread_title, and names Bob as the sender of his last message", async () => {
    s = await startWebSession([
      bobThread({ title: "Weekend", messages: [text("n1", BOB.fbid, 1_000, "hi")] }),
    ]);
    const [chat] = await s.adapter().listChats();
    expect(chat).toMatchObject({
      title: "Weekend",
      lastMessage: { sender: BOB.fullName, fromMe: false },
    });
  });
});

describe("the history of a browser login's chat", () => {
  const many = Array.from({ length: 25 }, (_, n) =>
    text(`m${n}`, BOB.fbid, (n + 1) * 1_000, `t${n}`),
  );

  test("is oldest first, and pages older messages with the end cursor until none are left", async () => {
    s = await startWebSession([bobThread({ messages: many })]);
    const adapter = s.adapter();

    const newest = await adapter.fetchMessages(BOB_CHAT, { limit: 20 });
    expect(newest.map((m) => m.text)).toEqual(many.slice(5).map((m) => m.text ?? ""));
    const older = await adapter.fetchMessages(BOB_CHAT, { limit: 20, before: messageId("mid.m5") });
    expect(older.map((m) => m.text)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(
      await adapter.fetchMessages(BOB_CHAT, { limit: 20, before: messageId("mid.m0") }),
    ).toEqual([]);
    expect(s.slide.variables("IGDMessageListOffMsysQuery")).toEqual([
      {
        id: BOB_THREAD,
        first: 20,
        after: "c:20",
        before: null,
        last: null,
        older_than_message_id: null,
        newer_than_message_id: null,
        __relay_internal__pv__IGDInitialMessagePageCountrelayprovider: 20,
      },
    ]);
  });

  test("shows non-text messages as placeholders and keys messages by message_id", async () => {
    const content = (typename: string, more: object = {}) => ({ __typename: typename, ...more });
    s = await startWebSession([
      bobThread({
        messages: [
          {
            id: "1",
            messageId: "mid.p",
            sender: BOB.fbid,
            ms: 1,
            content: content("SlideMessageImageContent"),
          },
          { id: "2", sender: BOB.fbid, ms: 2, content: content("SlideMessageVideosContent") },
          { id: "3", sender: BOB.fbid, ms: 3, content: content("SlideMessageAudiosContent") },
          { id: "4", sender: BOB.fbid, ms: 4, content: content("SlideMessageStoreStickerContent") },
          {
            id: "5",
            sender: BOB.fbid,
            ms: 5,
            content: content("SlideMessageXMAContent", { xma_text_body: "a.com" }),
          },
          { id: "6", sender: BOB.fbid, ms: 6, content: content("SlideMessageSomethingNew") },
        ],
      }),
    ]);
    const shown = await s.adapter().fetchMessages(BOB_CHAT, { limit: 20 });

    expect(shown.map((m) => [m.id, m.text])).toEqual([
      ["mid.p", "[사진]"],
      ["2", "[동영상]"],
      ["3", "[음성 메시지]"],
      ["4", "[스티커]"],
      ["5", "[링크] a.com"],
      ["6", "[지원하지 않는 메시지]"],
    ]);
  });
});

describe("sending from a browser login's session", () => {
  test("sends IGDirectTextSendMutation with every key, the unset ones null", async () => {
    s = await startWebSession();
    s.slide.now = 7_000;
    const sent = await s.adapter().send(BOB_CHAT, "안녕 Bob");

    const [variables] = s.slide.variables("IGDirectTextSendMutation");
    const { offline_threading_id: otid, ...rest } = variables ?? {};
    expect(rest).toEqual({
      ig_thread_igid: BOB_THREAD,
      recipient_igids: null,
      text: { sensitive_string_value: "안녕 Bob" },
      send_attribution: "igd_web_chat_tab:in_thread",
      reply_to_message_id: null,
      replied_to_client_context: null,
      replied_to_item_id: null,
      mentions: null,
      mentioned_user_ids: null,
      commands: null,
      sampled: null,
      forwarded_from_thread_id: null,
      is_forwarded_from_own_message: null,
    });
    const ms = Number(BigInt(String(otid)) >> 22n);
    expect(Math.abs(ms - Date.now())).toBeLessThan(60_000);
    expect(sent).toMatchObject({
      id: "mid.sent.3",
      fromMe: true,
      sender: "나",
      sentAt: new Date(7_000),
    });
  });

  test("a sent message shows up in the next history and list as the owner's", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.send(BOB_CHAT, "later");

    const history = await adapter.fetchMessages(BOB_CHAT, { limit: 20 });
    expect(history.at(-1)).toMatchObject({ id: "mid.sent.3", text: "later", fromMe: true });
    const [chat] = await adapter.listChats();
    expect(chat?.lastMessage?.text).toBe("later");
  });

  test("every GraphQL call carries the browser UA, the cookies and the login browser's values", async () => {
    s = await startWebSession();
    const adapter = s.adapter();
    await adapter.listChats();
    await adapter.send(BOB_CHAT, "x");

    const [page] = s.mock.requestsTo(PAGE_PATH);
    expect(Object.fromEntries(page?.headers ?? [])).toMatchObject({
      accept: WEB_VALUES.navigationAccept,
      "accept-language": WEB_VALUES.acceptLanguage,
      "sec-ch-prefers-color-scheme": "dark",
    });
    for (const request of s.mock.requestsTo(GRAPHQL_PATH)) {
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
        "viewport-width": "1920",
        dpr: "2",
        "x-ig-www-claim": "0",
        origin: "https://www.instagram.com",
        referer: "https://www.instagram.com/direct/inbox/",
        "sec-fetch-site": "same-origin",
      });
      expect(request.form).toMatchObject({
        __a: "1",
        __d: "www",
        __user: PAGE.userId,
        av: PAGE.eimu,
        server_timestamps: "true",
      });
    }
    expect(paths().every((path) => !path.includes("/api/v1/"))).toBe(true);
    expect(s.logs).toEqual([]);
  });

  test("a session stored before #97 keeps Chrome's defaults, sends no client hints and says once to connect again", async () => {
    s = await startWebSession(undefined, {});
    const adapter = s.adapter();
    await adapter.listChats();

    const [page] = s.mock.requestsTo(PAGE_PATH);
    const [graphql] = s.mock.requestsTo(GRAPHQL_PATH);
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
    }
    expect(s.logs).toEqual([
      "인스타 연결을 새로 하면 브라우저와 같은 헤더를 보내요. /연결 인스타 를 다시 해 주세요",
    ]);
  });
});
