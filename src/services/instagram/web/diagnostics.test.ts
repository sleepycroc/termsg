import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { rejection } from "../../../core/fixtures.test-support.ts";
import { COOKIES } from "../mock.test-support.ts";
import { startWebSession, WEB_HINTS, WEB_VALUES, type WebSession } from "./session.test-support.ts";
import { NOT_LOGGED_IN } from "./slide-envelope.test-support.ts";
import { createInstagramAdapter, DEFAULT_INSTAGRAM_OPTIONS } from "../adapter.ts";
import { CHROME_WEB_FETCH, netOver } from "../chrome/net.ts";
import { switchedOn } from "../chrome/switched-on.test-support.ts";
import { PAGE, storedFixture } from "./slide-fixtures.test-support.ts";
import { GRAPHQL_LOGIN_TEXT } from "./verdicts.ts";

const INBOX = "PolarisDirectInboxQuery";
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

let s: WebSession;

afterEach(async () => {
  await s.stop();
});

describe("what a GraphQL failure says", () => {
  test("1357001 names Instagram's summary, description, trace id and redirect path, then the actor flags", async () => {
    s = await startWebSession();
    s.slide.inject(INBOX, { ...NOT_LOGGED_IN, fbtrace_id: "AbC123xyz" });

    expect(await rejection(s.adapter().listChats())).toMatchObject({
      kind: "auth",
      message: `${GRAPHQL_LOGIN_TEXT} [summary "Not Logged In"; description "Please log in to continue."; fbtrace_id AbC123xyz; redirect /accounts/login/; av yes; av = USER_ID no; __user = pk no; __user from __eqmc yes; envelope v3; dynEqual unseen; csrEqual unseen; transport=bun; uaMajor=140; headerValues=browser; fetchAccept=browser]`,
    });
  });

  test.each([
    ["a session stored before #97", {}, "headerValues=default; fetchAccept=default]"],
    [
      "a login that saw no GraphQL fetch",
      {
        clientHints: JSON.stringify(WEB_HINTS),
        headerValues: JSON.stringify({ ...WEB_VALUES, fetchAccept: undefined }),
      },
      "headerValues=browser; fetchAccept=default]",
    ],
  ])("1357001 flags %s, with no value", async (_what, stored, flags) => {
    s = await startWebSession(undefined, stored);
    s.slide.inject(INBOX, NOT_LOGGED_IN);

    const message = messageOf(await rejection(s.adapter().listChats()));
    expect(message).toEndWith(`; uaMajor=140; ${flags}`);
    expect(message).not.toContain("en-US");
  });

  test("on the production default, 1357001 names the Chrome helper's target and the UA's major", async () => {
    s = await startWebSession();
    const helper = switchedOn(s.mock.fetch).helper;
    const open = spyOn(CHROME_WEB_FETCH, "open").mockImplementation(() => netOver(helper));
    const userAgent =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
    const options = {
      ...DEFAULT_INSTAGRAM_OPTIONS,
      ...s.mock.options,
      webFetch: DEFAULT_INSTAGRAM_OPTIONS.webFetch,
    };
    const adapter = createInstagramAdapter(
      { ...s.ctx, credentials: { ...s.ctx.credentials, userAgent } },
      options,
    );
    s.slide.inject(INBOX, NOT_LOGGED_IN);
    let message: string;
    try {
      message = messageOf(await rejection(adapter.listChats()));
    } finally {
      open.mockRestore();
      await adapter.close();
    }

    expect(message).toEndWith(
      "; transport=curl/chrome154; uaMajor=159; headerValues=browser; fetchAccept=browser]",
    );
  });

  test("1357001 says whether the login browser's own request sent the same __dyn and __csr, never the values", async () => {
    s = await startWebSession();
    const stored = { ...storedFixture(s.slide.tokens, 1), dynEqual: false, csrEqual: true };
    const credentials = { ...s.ctx.credentials, pageConfig: JSON.stringify(stored) };
    const adapter = createInstagramAdapter({ ...s.ctx, credentials }, s.mock.options);
    s.slide.inject(INBOX, NOT_LOGGED_IN);
    let message: string;
    try {
      message = messageOf(await rejection(adapter.listChats()));
    } finally {
      await adapter.close();
    }

    expect(message).toEndWith(
      "; envelope v3; dynEqual no; csrEqual yes; transport=bun; uaMajor=140; headerValues=browser; fetchAccept=browser]",
    );
    expect(message).not.toContain(PAGE.dyn);
    expect(message).not.toContain(PAGE.csr);
  });

  test("1357001 never shows a cookie, token or actor id the request carried", async () => {
    s = await startWebSession();
    const leaked = [
      COOKIES.sessionid,
      COOKIES.csrftoken,
      "lsd-qa",
      "dtsg-qa",
      PAGE.eimu,
      PAGE.userId,
    ];
    s.slide.inject(INBOX, {
      error: 1357001,
      errorSummary: `Not Logged In ${leaked.join(" ")}`,
      errorDescription: `for ${COOKIES.ds_user_id}`,
      redirectTo: `/accounts/login/${PAGE.userId}/`,
    });
    const message = messageOf(await rejection(s.adapter().listChats()));

    for (const secret of [...leaked, decodeURIComponent(COOKIES.sessionid)]) {
      expect(message).not.toContain(secret);
    }
    expect(message).toContain('summary "Not Logged In [redacted] [redacted]');
    expect(message).toContain("redirect /accounts/login/[redacted]/");
  });

  test("another error names its reason, trace id and redirect path, redacted", async () => {
    s = await startWebSession();
    s.slide.inject(INBOX, {
      errors: [{ message: `doc_id gone for ${COOKIES.ds_user_id}`, fbtrace_id: "Trace9" }],
      redirectTo: "https://www.instagram.com/somewhere/?u=1",
    });

    expect(await rejection(s.adapter().listChats())).toMatchObject({
      kind: "unavailable",
      message: `Instagram ${INBOX}: doc_id gone for [redacted] [fbtrace_id Trace9; redirect /somewhere/]`,
    });
  });
});
